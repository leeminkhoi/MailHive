import { applyD1Migrations, createExecutionContext, type D1Migration, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { createSession } from "../src/auth";
import worker from "../src/index";
import { hashPassword } from "../src/password";
import { prune } from "../src/prune";

const ADMIN = "boss@x.com";

const PASSWORD = "correct horse battery";
const HASH = await hashPassword(PASSWORD);

beforeEach(async () => {
	await reset();
	await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS);
	await env.DB.prepare("INSERT INTO users (email, name, role, password_hash, must_change, created_at) VALUES (?, 'Boss', 'admin', ?, 0, '')").bind(ADMIN, HASH).run();
	for (const [id, domain] of [[1, "a.com"], [2, "b.com"]] as const) {
		await env.MAIL.put(`att/${id}/0`, `file of ${domain}`);
		await env.DB.prepare(
			"INSERT INTO emails (id, raw_key, domain, to_address, subject, search_text, text_body, attachments, size, received_at) VALUES (?, ?, ?, ?, ?, ?, 'shared words', ?, 1, ?)",
		)
			.bind(id, `raw/${id}.eml`, domain, `x@${domain}`, `Hello ${domain}`, `hello ${domain} shared words`, JSON.stringify([{ key: `att/${id}/0`, name: "ảnh.txt", type: "text/html", size: 1, contentId: null }]), `2026-12-0${id}T00:00:00.000Z`)
			.run();
	}
});

async function send(token: string | null, method: string, path: string, body?: unknown, testEnv: Env = env, headers: Record<string, string> = {}) {
	const request = new Request(`https://mail.test${path}`, {
		method,
		headers: { ...(token ? { Cookie: `__Host-session=${token}` } : {}), "Content-Type": "application/json", ...headers },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return worker.fetch(request as Parameters<typeof worker.fetch>[0], testEnv, createExecutionContext());
}
/** A request in a session of this user; without such a user, with a cookie that means nothing. */
async function call(email: string, method: string, path: string, body?: unknown) {
	const id = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<number>("id");
	return send(id ? await createSession(env, id) : "none", method, path, body);
}
const login = (email: string, password: string, testEnv?: Env) => send(null, "POST", "/api/login", { email, password }, testEnv);
const cookieOf = (response: Response) => /__Host-session=(\w+)/.exec(response.headers.get("Set-Cookie") ?? "")?.[1] ?? null;
const json = async (response: Response | Promise<Response>) => (await response).json<any>();
const ids = async (email: string, query = "") => (await json(call(email, "GET", `/api/emails${query}`))).emails.map((e: any) => e.id);
const addUser = async (role: string, domains: string[] = []) => {
	const email = `${role}@x.com`;
	const { id, password } = await json(call(ADMIN, "POST", "/api/users", { email: email.toUpperCase(), name: role, role, domains }));
	await env.DB.prepare("UPDATE users SET must_change = 0 WHERE id = ?").bind(id).run();
	return { id: id as number, email, password: password as string };
};

it("answers nothing without a valid session", async () => {
	const expired = await createSession(env, 1);
	await env.DB.prepare("UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z'").run();
	for (const [method, path] of [["GET", "/api/me"], ["GET", "/api/domains"], ["GET", "/api/emails"], ["GET", "/api/emails/1"], ["GET", "/api/emails/1/attachments/0"], ["GET", "/api/users"], ["POST", "/api/users"], ["POST", "/api/password"]] as const) {
		for (const token of [null, "", "wrong", expired]) expect((await send(token, method, path)).status, `${method} ${path} ${token}`).toBe(401);
	}
	await prune(env);
	expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first("n")).toBe(0);
});

it("logs in with email and password, stays in, logs out", async () => {
	for (const [email, password] of [[ADMIN, "wrong password"], ["nobody@x.com", PASSWORD], [ADMIN, ""], ["", ""]] as const) {
		const answer = await login(email, password);
		expect([answer.status, cookieOf(answer)]).toEqual([401, null]);
	}
	const answer = await login(" Boss@X.com ", PASSWORD);
	for (const part of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/", "Max-Age=2592000"]) expect(answer.headers.get("Set-Cookie")).toContain(part);
	expect(await answer.json()).toEqual({ email: ADMIN, name: "Boss", role: "admin", mustChange: false, canSend: true });
	const token = cookieOf(answer)!;
	expect(JSON.stringify((await env.DB.prepare("SELECT * FROM sessions").all()).results)).not.toContain(token);
	const me = await send(token, "GET", "/api/me");
	expect(me.headers.get("Set-Cookie")).toContain("Max-Age=2592000");
	expect((await send(token, "POST", "/api/logout", {})).status).toBe(204);
	expect((await send(token, "GET", "/api/me")).status).toBe(401);
});

it("limits password tries", async () => {
	for (const used of ["email:boss@x.com", "ip:"]) {
		const full = { ...env, LOGIN_LIMIT: { limit: async ({ key }: { key: string }) => ({ success: key !== used }) } } as unknown as Env;
		expect((await login(ADMIN, PASSWORD, full)).status, used).toBe(429);
	}
});

it("a temporary password only opens the password change", async () => {
	const created = await json(call(ADMIN, "POST", "/api/users", { email: "new@x.com", name: "n", role: "all" }));
	const answer = await login("new@x.com", created.password);
	const [token, other] = [cookieOf(answer)!, cookieOf(await login("new@x.com", created.password))!];
	expect((await answer.json<any>()).mustChange).toBe(true);
	expect((await send(token, "GET", "/api/emails")).status).toBe(403);
	const change = (current: string, password: string) => send(token, "POST", "/api/password", { current, password });
	expect((await change("wrong", "my own password")).status).toBe(403);
	expect((await change(created.password, "short")).status).toBe(400);
	expect((await change(created.password, created.password)).status).toBe(400);
	expect((await change(created.password, "my own password")).status).toBe(204);
	expect((await send(token, "GET", "/api/emails")).status).toBe(200);
	expect((await send(other, "GET", "/api/me")).status).toBe(401);
	expect((await login("new@x.com", created.password)).status).toBe(401);
	expect((await login("new@x.com", "my own password")).status).toBe(200);
});

it("an admin resets a password: old one and sessions end", async () => {
	const { id, email, password } = await addUser("all");
	const token = await createSession(env, id);
	const fresh = await json(call(ADMIN, "POST", `/api/users/${id}/password`, {}));
	expect((await send(token, "GET", "/api/me")).status).toBe(401);
	expect((await login(email, password)).status).toBe(401);
	expect((await (await login(email, fresh.password)).json<any>()).mustChange).toBe(true);
});

it("an admin cannot lock themselves out", async () => {
	for (const change of [{ role: "all" }, { role: "admin", disabled: true }]) {
		expect((await call(ADMIN, "PUT", "/api/users/1", { email: ADMIN, name: "b", ...change })).status).toBe(409);
	}
	expect((await call(ADMIN, "DELETE", "/api/users/1")).status).toBe(409);
	expect(await (await call(ADMIN, "GET", "/api/users")).text()).not.toMatch(/scrypt|password/);
});

it("a user of a.com cannot reach b.com in any way", async () => {
	const { email } = await addUser("domains", ["A.com"]);
	expect(await ids(email)).toEqual([1]);
	expect(await ids(email, "?domain=b.com")).toEqual([]);
	expect(await ids(email, "?q=shared")).toEqual([1]);
	expect(await json(call(email, "GET", "/api/domains"))).toEqual([{ domain: "a.com", dash: 0, total: 1, unread: 1 }]);
	expect((await call(email, "GET", "/api/emails/1")).status).toBe(200);
	expect((await call(email, "GET", "/api/emails/2")).status).toBe(404);
	expect((await call(email, "GET", "/api/emails/1/attachments/0")).status).toBe(200);
	expect((await call(email, "GET", "/api/emails/2/attachments/0")).status).toBe(404);
});

it("a user without domains reads nothing; all and admin read everything", async () => {
	expect(await ids((await addUser("domains")).email)).toEqual([]);
	expect(await ids((await addUser("all")).email)).toEqual([2, 1]);
	expect(await ids((await addUser("admin")).email)).toEqual([2, 1]);
	expect(await ids(ADMIN)).toEqual([2, 1]);
});

it("only admins manage users", async () => {
	const { id, email } = await addUser("all");
	for (const [method, path] of [["GET", "/api/users"], ["POST", "/api/users"], ["PUT", `/api/users/${id}`], ["POST", `/api/users/${id}/password`], ["DELETE", `/api/users/${id}`]] as const) {
		expect((await call(email, method, path, method === "GET" ? undefined : { email: "x@x.com", name: "x", role: "admin" })).status, `${method} ${path}`).toBe(403);
	}
	expect((await call((await addUser("admin")).email, "GET", "/api/users")).status).toBe(200);
});

it("changes work at once: domains, email, disabled, deleted", async () => {
	const { id, email, password } = await addUser("domains", ["a.com"]);
	const put = (change: object) => call(ADMIN, "PUT", `/api/users/${id}`, { email, name: "u", role: "domains", domains: ["b.com"], ...change });
	expect((await put({})).status).toBe(204);
	expect(await ids(email)).toEqual([2]);
	await put({ disabled: true });
	expect((await call(email, "GET", "/api/me")).status).toBe(401);
	expect((await login(email, password)).status).toBe(401);
	await put({ email: "new@x.com" });
	expect((await login(email, password)).status).toBe(401);
	expect(await ids("new@x.com")).toEqual([2]);
	await call(ADMIN, "DELETE", `/api/users/${id}`);
	expect((await login("new@x.com", password)).status).toBe(401);
	expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM user_domains").first("n")).toBe(0);
});

it("one user per email", async () => {
	const { email } = await addUser("all");
	const other = await addUser("domains", ["a.com"]);
	expect((await call(ADMIN, "POST", "/api/users", { email, name: "x", role: "admin" })).status).toBe(409);
	expect((await call(ADMIN, "PUT", `/api/users/${other.id}`, { email, name: "x", role: "all" })).status).toBe(409);
	expect(await ids(other.email)).toEqual([1]);
});

it("refuses a bad user", async () => {
	for (const body of [null, {}, { email: "not an email", name: "x", role: "all" }, { email: "x@x.com", name: "x", role: "root" }, { email: "x@x.com", name: "x", role: "domains", domains: ["not a domain"] }, { email: "x@x.com", name: "x", role: "domains", domains: "a.com" }]) {
		expect((await call(ADMIN, "POST", "/api/users", body)).status).toBe(400);
	}
});

it("answers are never cached", async () => {
	expect((await call(ADMIN, "GET", "/api/me")).headers.get("Cache-Control")).toContain("no-store");
});

it("pages without a gap or a repeat, searches long text and wildcards literally", async () => {
	await env.DB.batch(Array.from({ length: 120 }, (_, i) =>
		env.DB.prepare("INSERT INTO emails (raw_key, domain, to_address, subject, size, received_at) VALUES (?, 'c.com', 'x@c.com', '50% off', 1, '2026-12-05T00:00:00.000Z')").bind(`raw/c${i}`)));
	const seen: number[] = [];
	let cursor: string | null = "";
	while (cursor !== null) {
		const page: any = await json(call(ADMIN, "GET", `/api/emails?cursor=${encodeURIComponent(cursor)}`));
		seen.push(...page.emails.map((e: any) => e.id));
		cursor = page.nextCursor;
	}
	expect(seen).toHaveLength(122);
	expect(new Set(seen).size).toBe(122);
	expect(await ids(ADMIN, "?q=HELLO%20a")).toEqual([1]);
	expect(await ids(ADMIN, "?q=%25&domain=a.com")).toEqual([]);
	expect(await ids(ADMIN, `?q=${"x".repeat(200)}`)).toEqual([]);
});

it("serves an attachment only as a download", async () => {
	const { headers } = await call(ADMIN, "GET", "/api/emails/1/attachments/0");
	expect(headers.get("Content-Type")).toBe("application/octet-stream");
	expect(headers.get("Content-Disposition")).toBe("attachment; filename*=UTF-8''%E1%BA%A3nh.txt");
	expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
});

it("makes the first admin at their first login, and only while there is no user", async () => {
	const fresh = { ...env, ADMIN_EMAIL: " First@X.com ", ADMIN_PASSWORD: "first long password" } as Env;
	expect((await login("first@x.com", "first long password", fresh)).status).toBe(401); // there is a user already
	await env.DB.prepare("DELETE FROM users").run();
	expect((await login("first@x.com", "first long password")).status).toBe(401); // nothing set
	expect((await login("other@x.com", "first long password", fresh)).status).toBe(401);
	expect((await login("first@x.com", "another password", fresh)).status).toBe(401);
	expect((await login("first@x.com", "short", { ...fresh, ADMIN_PASSWORD: "short" })).status).toBe(401);
	expect(await env.DB.prepare("SELECT count(*) AS n FROM users").first("n")).toBe(0);
	expect(await json(login("first@x.com", "first long password", fresh))).toMatchObject({ email: "first@x.com", role: "admin", mustChange: false });
	// A password changed later is not undone by the one that was set.
	await env.DB.prepare("UPDATE users SET password_hash = ?").bind(HASH).run();
	expect((await login("first@x.com", "first long password", fresh)).status).toBe(401);
	expect((await login("first@x.com", PASSWORD, fresh)).status).toBe(200);
});
