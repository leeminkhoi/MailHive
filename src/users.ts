import { Hono } from "hono";
import { type AppEnv, isEmail, requireAdmin, ROLE, type Role } from "./auth";
import { deleteDrafts } from "./delete";
import { hashPassword, temporaryPassword } from "./password";

const ROLES: Role[] = ["admin", "all", "domains", "labels"];

/** Admin: people, and what they may read. */
export const users = new Hono<AppEnv>();
users.use(requireAdmin);

interface UserInput {
	email: string;
	name: string;
	role: Role;
	domains: string[];
	/** Ids: also conversations with these, of any domain. */
	labels: number[];
	disabled: boolean;
	canSend: boolean;
}

/** The checked body, or what is wrong with it. */
function parse(body: any): UserInput | string {
	const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
	if (!isEmail(email)) return "email: a valid address";
	const name = typeof body?.name === "string" ? body.name.trim() : "";
	if (!name || name.length > 100) return "name: 1 to 100 characters";
	if (!ROLES.includes(body.role)) return `role: ${ROLES.join(", ")}`;
	const domains: unknown = body.domains ?? [];
	if (!Array.isArray(domains) || !domains.every((d) => typeof d === "string" && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(d))) {
		return "domains: a list of domain names";
	}
	const labels: unknown = body.labels ?? [];
	if (!Array.isArray(labels) || !labels.every(Number.isSafeInteger)) return "labels: a list of ids";
	return { email, name, role: body.role, domains: [...new Set(domains.map((d: string) => d.toLowerCase()))], labels, disabled: body.disabled === true, canSend: body.canSend === true };
}

/** The columns role and labels_only. */
const stored = (role: Role): [string, number] => (role === "labels" ? ["all", 1] : [role, 0]);
const addAccess = (env: Env, id: number, { domains, labels }: UserInput) => [
	env.DB.prepare("INSERT INTO user_domains (user_id, domain) SELECT ?, value FROM json_each(?)").bind(id, JSON.stringify(domains)),
	env.DB.prepare("INSERT INTO user_labels (user_id, label_id) SELECT ?, id FROM labels WHERE id IN (SELECT value FROM json_each(?))").bind(id, JSON.stringify(labels)),
];

users.get("/", async (c) => {
	const { results } = await c.env.DB.prepare(
		`SELECT id, email, name, ${ROLE}, disabled, can_send, created_at,
			(SELECT json_group_array(domain) FROM user_domains WHERE user_id = users.id) AS domains,
			(SELECT json_group_array(label_id) FROM user_labels WHERE user_id = users.id) AS labels
		FROM users ORDER BY name`,
	).all<{ domains: string; labels: string; disabled: number; can_send: number }>();
	return c.json(results.map(({ can_send, ...row }) => ({ ...row, disabled: row.disabled === 1, canSend: can_send === 1, domains: JSON.parse(row.domains), labels: JSON.parse(row.labels) })));
});

users.post("/", async (c) => {
	const input = parse(await c.req.json().catch(() => null));
	if (typeof input === "string") return c.json({ error: input }, 400);
	const password = temporaryPassword();
	const row = await c.env.DB.prepare(
		"INSERT INTO users (email, name, role, labels_only, password_hash, disabled, can_send, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING RETURNING id",
	)
		.bind(input.email, input.name, ...stored(input.role), await hashPassword(password), input.disabled ? 1 : 0, input.canSend ? 1 : 0, new Date().toISOString())
		.first<{ id: number }>();
	if (!row) return c.json({ error: "This email is already a user" }, 409);
	await c.env.DB.batch(addAccess(c.env, row.id, input));
	return c.json({ id: row.id, password }, 201);
});

/** Forgotten password: a new temporary one, shown once. The user is logged out everywhere. */
users.post("/:id/password", async (c) => {
	const id = Number(c.req.param("id"));
	const password = temporaryPassword();
	const [updated] = await c.env.DB.batch([
		c.env.DB.prepare("UPDATE users SET password_hash = ?, must_change = 1 WHERE id = ?").bind(await hashPassword(password), id),
		c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
	]);
	return updated!.meta.changes ? c.json({ password }) : c.json({ error: "Not found" }, 404);
});

users.put("/:id", async (c) => {
	const id = Number(c.req.param("id"));
	const input = parse(await c.req.json().catch(() => null));
	if (typeof input === "string") return c.json({ error: input }, 400);
	// So there is always an admin left.
	if (id === c.var.user.id && (input.role !== "admin" || input.disabled)) return c.json({ error: "Not on yourself" }, 409);
	if (!(await c.env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(id).first())) return c.json({ error: "Not found" }, 404);
	if (await c.env.DB.prepare("SELECT 1 FROM users WHERE email = ? AND id <> ?").bind(input.email, id).first()) {
		return c.json({ error: "This email is already a user" }, 409);
	}
	await c.env.DB.batch([
		c.env.DB.prepare("UPDATE users SET email = ?, name = ?, role = ?, labels_only = ?, disabled = ?, can_send = ? WHERE id = ?").bind(input.email, input.name, ...stored(input.role), input.disabled ? 1 : 0, input.canSend ? 1 : 0, id),
		c.env.DB.prepare("DELETE FROM user_domains WHERE user_id = ?").bind(id),
		c.env.DB.prepare("DELETE FROM user_labels WHERE user_id = ?").bind(id),
		...addAccess(c.env, id, input),
	]);
	return c.body(null, 204);
});

users.delete("/:id", async (c) => {
	const id = Number(c.req.param("id"));
	if (id === c.var.user.id) return c.json({ error: "Not on yourself" }, 409);
	await deleteDrafts(c.env, "user_id = ?", id); // the row alone would leave their files in R2
	const { meta } = await c.env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run();
	return meta.changes ? c.body(null, 204) : c.json({ error: "Not found" }, 404);
});
