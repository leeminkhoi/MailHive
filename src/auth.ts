import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { checkPassword, hashPassword } from "./password";

/** all = the mail of every domain, domains = of user_domains and with user_labels, labels = only with user_labels, of every domain. */
export type Role = "admin" | "all" | "domains" | "labels";
/** The role as the code knows it (migrations/0013_labels_only.sql). */
export const ROLE = "iif(labels_only = 1, 'labels', role) AS role";

export interface User {
	id: number;
	email: string;
	name: string;
	role: Role;
	must_change: number;
	can_send: number;
}

export type AppEnv = { Bindings: Env; Variables: { user: User } };

const COOKIE = "session";
const SESSION_DAYS = 30; // from the last visit
const MIN_PASSWORD = 10;
const MAX_PASSWORD = 200;

export async function sha256(value: string): Promise<string> {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).toHex();
}

const expiry = () => new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();

/** A new session; returns its cookie value, of which only the hash is stored. */
export async function createSession(env: Env, userId: number): Promise<string> {
	const token = crypto.getRandomValues(new Uint8Array(32)).toHex();
	await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await sha256(token), userId, expiry()).run();
	return token;
}

function setSessionCookie(c: Context, token: string): void {
	setCookie(c, COOKIE, token, { prefix: "host", secure: true, httpOnly: true, sameSite: "Strict", path: "/", maxAge: SESSION_DAYS * 86_400 });
}

const sessionToken = (c: Context) => getCookie(c, COOKIE, "host") ?? "";
export const sessionHash = (c: Context) => sha256(sessionToken(c));
export const isEmail = (email: string) => email.length <= 254 && /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email);
export const canSend = (user: User) => user.role === "admin" || user.can_send === 1;
const publicUser = (user: User) => ({ email: user.email, name: user.name, role: user.role, mustChange: user.must_change === 1, canSend: canSend(user) });

/** Read on every request: disabling a user, or changing their domains or password, works at once. */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
	const token = sessionToken(c);
	const user =
		token &&
		(await c.env.DB.prepare(
			`SELECT users.id, email, name, ${ROLE}, must_change, can_send FROM sessions JOIN users ON users.id = user_id
			WHERE token_hash = ? AND expires_at > ? AND disabled = 0`,
		)
			.bind(await sha256(token), new Date().toISOString())
			.first<User>());
	if (!user) return c.json({ error: "Login needed" }, 401);
	c.set("user", user);
	await next();
});

/** After requireUser: a password made by an admin opens nothing until its owner changed it. */
export const requireOwnPassword = createMiddleware<AppEnv>(async (c, next) => {
	if (c.var.user.must_change) return c.json({ error: "Password change needed" }, 403);
	await next();
});

export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
	if (c.var.user.role !== "admin") return c.json({ error: "Admin only" }, 403);
	await next();
});

export const requireSender = createMiddleware<AppEnv>(async (c, next) => {
	if (!canSend(c.var.user)) return c.json({ error: "Not allowed to send" }, 403);
	await next();
});

/** SQL condition on emails.domain (or domains.domain) with its bound values: the domains a user works for, and may send from. */
export function domainsOf(user: User): { sql: string; values: number[] } {
	return user.role === "domains"
		? { sql: "domain IN (SELECT domain FROM user_domains WHERE user_id = ?)", values: [user.id] }
		: { sql: "1 = 1", values: [] };
}

/** SQL condition on emails: the mail of their domains, and conversations with a label they were given (only these for the role labels). Every query that reads mail must include it. */
export function visibleTo(user: User): { sql: string; values: number[] } {
	const own = domainsOf(user);
	const labelled = "thread_id IN (SELECT thread_id FROM thread_labels JOIN user_labels USING (label_id) WHERE user_id = ?)";
	if (user.role === "labels") return { sql: labelled, values: [user.id] };
	return user.role === "domains" ? { sql: `(${own.sql} OR ${labelled})`, values: [...own.values, user.id] } : own;
}

export const auth = new Hono<AppEnv>();

/** While there is no user at all: the login set as ADMIN_EMAIL and ADMIN_PASSWORD becomes the admin. Later these two do nothing. */
async function firstAdmin(env: Env, email: string, password: string): Promise<void> {
	if (await env.DB.prepare("SELECT 1 FROM users LIMIT 1").first()) return;
	const wanted = env.ADMIN_PASSWORD ?? "";
	if (wanted.length < MIN_PASSWORD || !isEmail(email) || email !== env.ADMIN_EMAIL?.trim().toLowerCase() || (await sha256(password)) !== (await sha256(wanted))) return;
	await env.DB.prepare("INSERT INTO users (email, name, role, password_hash, must_change, created_at) SELECT ?, 'Admin', 'admin', ?, 0, ? WHERE NOT EXISTS (SELECT 1 FROM users)")
		.bind(email, await hashPassword(password), new Date().toISOString())
		.run();
}

auth.post("/login", async (c) => {
	const body = await c.req.json<Record<string, unknown>>().catch(() => null);
	const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
	const password = typeof body?.password === "string" ? body.password : "";
	if (!email || !password || password.length > MAX_PASSWORD) return c.json({ error: "Wrong email or password" }, 401);

	// Per account and per address, so neither one account nor many can be guessed at speed.
	for (const key of [`email:${email}`, `ip:${c.req.header("CF-Connecting-IP") ?? ""}`]) {
		if (!(await c.env.LOGIN_LIMIT.limit({ key })).success) return c.json({ error: "Too many tries" }, 429);
	}
	await firstAdmin(c.env, email, password);
	const user = await c.env.DB.prepare(`SELECT id, email, name, ${ROLE}, must_change, can_send, password_hash FROM users WHERE email = ? AND disabled = 0`).bind(email).first<User & { password_hash: string }>();
	if (!(await checkPassword(password, user?.password_hash)) || !user) return c.json({ error: "Wrong email or password" }, 401);
	setSessionCookie(c, await createSession(c.env, user.id));
	return c.json(publicUser(user));
});

auth.post("/logout", async (c) => {
	await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(sessionToken(c))).run();
	deleteCookie(c, COOKIE, { prefix: "host", secure: true, path: "/" });
	return c.body(null, 204);
});

/** Opening the app: who it is, and 30 more days. */
auth.get("/me", requireUser, async (c) => {
	const token = sessionToken(c);
	await c.env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").bind(expiry(), await sha256(token)).run();
	setSessionCookie(c, token);
	return c.json(publicUser(c.var.user));
});

/** {name, email, password?}: own name and login email; another email needs the password. */
auth.put("/me", requireUser, requireOwnPassword, async (c) => {
	const { user } = c.var;
	const body = await c.req.json<Record<string, unknown>>().catch(() => null);
	const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
	const [name, email] = [text(body?.name), text(body?.email).toLowerCase()];
	if (!name || name.length > 100 || !isEmail(email)) return c.json({ error: "name: 1 to 100 characters; email: a valid address" }, 400);
	if (email !== user.email) {
		const password = typeof body?.password === "string" ? body.password : "";
		if (!(await c.env.LOGIN_LIMIT.limit({ key: `email:${user.email}` })).success) return c.json({ error: "Too many tries" }, 429);
		const stored = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first<string>("password_hash");
		if (password.length > MAX_PASSWORD || !(await checkPassword(password, stored ?? undefined))) return c.json({ error: "Wrong password" }, 403);
	}
	const { meta } = await c.env.DB.prepare("UPDATE OR IGNORE users SET name = ?, email = ? WHERE id = ?").bind(name, email, user.id).run();
	return meta.changes ? c.json(publicUser({ ...user, name, email })) : c.json({ error: "This email is already a user" }, 409);
});

/** Own password. Every other session of the user ends. */
auth.post("/password", requireUser, async (c) => {
	const { user } = c.var;
	const body = await c.req.json<Record<string, unknown>>().catch(() => null);
	const current = typeof body?.current === "string" ? body.current : "";
	const password = typeof body?.password === "string" ? body.password : "";
	if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) return c.json({ error: `password: ${MIN_PASSWORD} to ${MAX_PASSWORD} characters` }, 400);
	if (password === current) return c.json({ error: "password: not the current one" }, 400);
	if (!(await c.env.LOGIN_LIMIT.limit({ key: `email:${user.email}` })).success) return c.json({ error: "Too many tries" }, 429);
	const stored = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first<string>("password_hash");
	if (current.length > MAX_PASSWORD || !(await checkPassword(current, stored ?? undefined))) return c.json({ error: "Wrong password" }, 403);
	await c.env.DB.batch([
		c.env.DB.prepare("UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?").bind(await hashPassword(password), user.id),
		c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?").bind(user.id, await sha256(sessionToken(c))),
	]);
	return c.body(null, 204);
});
