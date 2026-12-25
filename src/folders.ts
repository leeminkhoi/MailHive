import { type Context, Hono } from "hono";
import { type AppEnv, requireAdmin, visibleTo } from "./auth";
import { inDash, section } from "./mailbox";
import { domainList } from "./text";

/** Where a mail is, one at a time; what people add themselves are labels. */
export const FOLDERS = ["inbox", "sent", "archive", "spam", "trash"];

/** Whether the section has this category. */
export const hasCategory = async (env: Env, dash: number, key: string) => !!(await env.DB.prepare("SELECT 1 FROM categories WHERE dash = ? AND key = ? AND hidden = 0").bind(dash, key).first());

/** Labels and categories: the same for everyone, each section (?dash=1) has its own. Anyone may add one, only an admin changes or removes it. */
export const folders = new Hono<AppEnv>();

/** Everything the menu shows: labels with their unread mails (not spam and trash), categories (kinds), unread mails per folder and per category of the inbox (?dash=1&domain=a.com,b.com), drafts. */
folders.get("/folders", async (c) => {
	const visible = visibleTo(c.var.user);
	const domain = c.req.query("domain");
	const scope = `${visible.sql} AND ${section(c)} ${domain ? "AND domain IN (SELECT value FROM json_each(?))" : ""}`;
	const values = [...visible.values, ...(domain ? [domainList(domain)] : [])];
	const [labels, kinds, unread, categories, drafts] = await c.env.DB.batch<any>([
		c.env.DB.prepare(`SELECT id, name, color, coalesce(n, 0) AS unread FROM labels LEFT JOIN (SELECT label_id, COUNT(*) AS n FROM thread_labels JOIN emails USING (thread_id) WHERE read = 0 AND folder NOT IN ('spam', 'trash') AND ${scope} GROUP BY label_id) ON label_id = id WHERE ${section(c)} ORDER BY name`).bind(...values),
		c.env.DB.prepare(`SELECT key, name FROM categories WHERE ${section(c)} AND hidden = 0 ORDER BY rowid`),
		c.env.DB.prepare(`SELECT folder, COUNT(*) AS n FROM emails WHERE read = 0 AND ${scope} GROUP BY folder`).bind(...values),
		c.env.DB.prepare(`SELECT category, COUNT(*) AS n FROM emails WHERE folder = 'inbox' AND read = 0 AND category IS NOT NULL AND ${scope} GROUP BY category`).bind(...values),
		c.env.DB.prepare("SELECT COUNT(*) AS n FROM drafts WHERE user_id = ?").bind(c.var.user.id),
	]);
	return c.json({
		folders: [], // read by pages opened before folders became labels
		labels: labels!.results,
		kinds: kinds!.results,
		unread: Object.fromEntries(unread!.results.map((row) => [row.folder, row.n])),
		categories: Object.fromEntries(categories!.results.map((row) => [row.category, row.n])),
		drafts: drafts!.results[0].n,
	});
});

async function input(c: Context<AppEnv>): Promise<{ name: string; color: string } | null> {
	const body = await c.req.json<{ name?: unknown; color?: unknown }>().catch(() => null);
	const name = typeof body?.name === "string" ? body.name.trim() : "";
	const color = typeof body?.color === "string" ? body.color : "";
	return name && name.length <= 60 ? { name, color } : null;
}
const COLOR = /^#[0-9a-f]{6}$/;
const BAD = { error: "name: 1 to 60 characters; color: #rrggbb" };
const TAKEN = { error: "This name exists" };

folders.post("/labels", async (c) => {
	const label = await input(c);
	if (!label || !COLOR.test(label.color)) return c.json(BAD, 400);
	const row = await c.env.DB.prepare("INSERT INTO labels (name, color, dash) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING id, name, color").bind(label.name, label.color, inDash(c)).first();
	return row ? c.json(row, 201) : c.json(TAKEN, 409);
});
folders.put("/labels/:id", requireAdmin, async (c) => {
	const label = await input(c);
	if (!label || !COLOR.test(label.color)) return c.json(BAD, 400);
	const { meta } = await c.env.DB.prepare("UPDATE OR IGNORE labels SET name = ?, color = ? WHERE id = ?").bind(label.name, label.color, Number(c.req.param("id"))).run();
	return meta.changes ? c.body(null, 204) : c.json(TAKEN, 409);
});
folders.delete("/labels/:id", requireAdmin, async (c) => {
	await c.env.DB.prepare("DELETE FROM labels WHERE id = ?").bind(Number(c.req.param("id"))).run();
	return c.body(null, 204);
});

/** The name of one that was removed brings that one back, and mail is sorted into it by itself again. */
folders.post("/categories", async (c) => {
	const category = await input(c);
	if (!category) return c.json(BAD, 400);
	const row = await c.env.DB.prepare("INSERT INTO categories (key, name, dash) VALUES (?, ?, ?) ON CONFLICT (dash, name) DO UPDATE SET hidden = 0 WHERE hidden = 1 RETURNING key, name")
		.bind(crypto.randomUUID().slice(0, 8), category.name, inDash(c))
		.first();
	return row ? c.json(row, 201) : c.json(TAKEN, 409);
});
folders.put("/categories/:key", requireAdmin, async (c) => {
	const category = await input(c);
	if (!category) return c.json(BAD, 400);
	const { meta } = await c.env.DB.prepare(`UPDATE OR IGNORE categories SET name = ? WHERE key = ? AND ${section(c)}`).bind(category.name, c.req.param("key")).run();
	return meta.changes ? c.body(null, 204) : c.json(TAKEN, 409);
});
/** Its mail stays where it is, without a category; rules and learned senders stop naming it. */
folders.delete("/categories/:key", requireAdmin, async (c) => {
	const key = c.req.param("key");
	const own = "key IN ('person', 'order', 'finance', 'notice', 'promo')";
	await c.env.DB.batch([
		c.env.DB.prepare(`UPDATE categories SET hidden = 1 WHERE key = ? AND ${section(c)} AND ${own}`).bind(key),
		c.env.DB.prepare(`DELETE FROM categories WHERE key = ? AND ${section(c)} AND NOT ${own}`).bind(key),
		c.env.DB.prepare(`UPDATE rules SET category = NULL WHERE category = ? AND ${section(c)}`).bind(key),
		c.env.DB.prepare(`DELETE FROM sender_categories WHERE category = ? AND ${section(c)}`).bind(key),
		c.env.DB.prepare(`UPDATE emails SET category = NULL WHERE category = ? AND ${section(c)}`).bind(key),
	]);
	return c.body(null, 204);
});
