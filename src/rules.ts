import { Hono } from "hono";
import { type AppEnv, requireAdmin } from "./auth";
import { hasCategory } from "./folders";
import { inDash, section } from "./mailbox";
import { searchable, subjectKey } from "./text";

const MAX_RULES = 100;
const MAX_WORDS = 50; // per rule: D1 takes at most 100 bound values per query
const MAX_TEXT = 2000;

export interface Rule {
	id: number;
	from_text: string;
	to_text: string;
	subject_text: string;
	words: string;
	has_file: number;
	/** archive (= not in the inbox), spam or trash. */
	folder: string | null;
	label_id: number | null;
	category: string | null;
	star: number;
	mark_read: number;
	enabled: number;
	/** The section it works in. */
	dash: number;
}

const COLUMNS: ["from_text" | "to_text" | "subject_text" | "words", string][] = [
	["from_text", "from_key"],
	["to_text", "lower(to_address || ' ' || coalesce(to_list, '') || ' ' || coalesce(cc_list, ''))"],
	["subject_text", "subject_key"],
	["words", "coalesce(search_text, '')"],
];

interface Word {
	text: string;
	whole: boolean;
	not: boolean;
}
/** a, b + c, "d", -e = a, or both b and c, or d as a whole word; and never e. Signs inside quotes are part of the words. */
function split(text: string): Word[][] {
	const quoted: string[] = [];
	const plain = text.replace(/[“”]/g, '"').replace(/\0/g, "").replace(/"([^"]*)"/g, (_, inside: string) => `\0${quoted.push(inside) - 1}\0`);
	return plain.split(",").map((way) => way.split(/(?<!\S)\+(?!\S)/).flatMap((part) => {
		const not = /^\s*-(?=\S)/.test(part);
		if (not) part = part.replace("-", "");
		const whole = /^\s*\0(\d+)\0\s*$/.exec(part);
		const word = searchable(whole ? quoted[Number(whole[1])]! : part.replace(/\0(\d+)\0/g, (_, i) => quoted[Number(i)]!)).trim();
		return word ? [{ text: word, whole: !!whole, not }] : [];
	})).filter((way) => way.length > 0);
}

function contains(column: string, word: Word): [sql: string, value: string] {
	const pattern = `*[^a-z0-9]${word.text.replace(/[*?[]/g, "[$&]")}[^a-z0-9]*`;
	// D1 refuses patterns over 50 bytes; a phrase that long is not part of a longer word.
	return word.whole && new TextEncoder().encode(pattern).length <= 50 ? [`' ' || ${column} || ' ' GLOB ?`, pattern] : [`instr(${column}, ?) > 0`, word.text];
}

/** The mails in `scope` that the rule fits. */
function fitting(rule: Omit<Rule, "id">, scope: string, bound: (string | number)[]): { sql: string; values: (string | number)[] } {
	const where = [scope, `emails.dash = ${rule.dash}`];
	const values = [...bound];
	for (const [field, column] of COLUMNS) {
		const ways = split(rule[field]);
		const all = (way: Word[]) => way.map((word) => {
			// subject_key has no "Re:" in front, so neither may what is looked for.
			const [sql, value] = contains(column, field === "subject_text" ? { ...word, text: subjectKey(word.text) || word.text } : word);
			values.push(value);
			return word.not ? `NOT (${sql})` : sql;
		}).join(" AND ");
		const wanted = ways.filter((way) => way.some((word) => !word.not));
		if (wanted.length) where.push(`(${wanted.map(all).join(" OR ")})`);
		for (const way of ways) if (!wanted.includes(way)) where.push(all(way));
	}
	if (rule.has_file) where.push("emails.attachments <> '[]'");
	return { sql: where.join(" AND "), values };
}

/** What the rule does to the mails in `scope` that it fits. The label first: the update may change what fits. */
export function ruleStatements(env: Env, rule: Rule, scope: string, ...bound: (string | number)[]): D1PreparedStatement[] {
	const { sql: fits, values } = fitting(rule, scope, bound);
	const statements: D1PreparedStatement[] = [];
	// Joined with labels: one that was just deleted is left out instead of failing the whole mail.
	if (rule.label_id) statements.push(env.DB.prepare(`INSERT OR IGNORE INTO thread_labels (thread_id, label_id) SELECT thread_id, labels.id FROM emails JOIN labels ON labels.id = ? WHERE thread_id IS NOT NULL AND ${fits}`).bind(rule.label_id, ...values));
	const set: string[] = [];
	const sets: string[] = [];
	for (const column of ["category", "folder"] as const) {
		if (!rule[column]) continue;
		set.push(`${column} = ?`);
		sets.push(rule[column]);
	}
	if (rule.star) set.push("starred = 1");
	if (rule.mark_read) set.push("read = 1");
	if (set.length) statements.push(env.DB.prepare(`UPDATE emails SET ${set.join(", ")} WHERE ${fits}`).bind(...sets, ...values));
	return statements;
}

/** For a mail that has just come in. */
export async function newMailRules(env: Env, rawKey: string, dash: number): Promise<D1PreparedStatement[]> {
	const { results } = await env.DB.prepare("SELECT * FROM rules WHERE enabled = 1 AND dash = ? ORDER BY id").bind(dash).all<Rule>();
	return results.flatMap((rule) => ruleStatements(env, rule, "raw_key = ?", rawKey));
}

/** Each section (?dash=1) has its own. Admin: they change what everybody finds in the inbox. */
export const rules = new Hono<AppEnv>();
rules.use(requireAdmin);

async function parse(env: Env, body: any, dash: number, conditionsOnly = false): Promise<Omit<Rule, "id"> | string> {
	const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
	const rule = {
		from_text: text(body?.from_text),
		to_text: text(body?.to_text),
		subject_text: text(body?.subject_text),
		words: text(body?.words),
		has_file: Number(body?.has_file === true),
		folder: text(body?.folder) || null,
		label_id: Number(body?.label_id) || null,
		category: text(body?.category) || null,
		star: Number(body?.star === true),
		mark_read: Number(body?.mark_read === true),
		enabled: Number(body?.enabled !== false),
		dash,
	};
	const conditions = [rule.from_text, rule.to_text, rule.subject_text, rule.words];
	const words = conditions.flatMap(split).flat();
	if (!rule.has_file && words.every((word) => word.not)) return "condition"; // it would take every mail, or nearly
	if (words.length > MAX_WORDS || conditions.some((c) => c.length > MAX_TEXT)) return "long";
	if (conditionsOnly) return rule;
	if (!rule.folder && !rule.label_id && !rule.category && !rule.star && !rule.mark_read) return "action";
	if (rule.folder && !["archive", "spam", "trash"].includes(rule.folder)) return "folder";
	if (rule.category && !(await hasCategory(env, dash, rule.category))) return "category";
	if (rule.label_id && !(await env.DB.prepare("SELECT 1 FROM labels WHERE id = ? AND dash = ?").bind(rule.label_id, dash).first())) return "label";
	return rule;
}

rules.get("/", async (c) => c.json((await c.env.DB.prepare(`SELECT * FROM rules WHERE ${section(c)} ORDER BY id`).all()).results));

/** Who has written to this section (/from) and the addresses written to (/to), the most frequent first: offered while writing a rule. */
for (const side of ["from", "to"])
	rules.get(`/${side}`, async (c) => c.json((await c.env.DB.prepare(`SELECT ${side}_address AS address, COUNT(*) AS count FROM emails WHERE ${section(c)} AND outgoing = 0 AND ${side}_address LIKE '%_@_%' GROUP BY ${side}_address ORDER BY count DESC, address LIMIT 5000`).all()).results));

/** The senders whose category was corrected (POST /emails/category). domain "" = in every domain; category "" = none. */
rules.get("/senders", async (c) => c.json((await c.env.DB.prepare(`SELECT from_address, domain, category FROM sender_categories WHERE ${section(c)} ORDER BY rowid DESC LIMIT 500`).all()).results));

/** {from_address, domain, category}: another category, also for the mail that is here. */
rules.put("/senders", async (c) => {
	const { from_address: from = "", domain = "", category = "" } = await c.req.json<Record<string, string>>();
	if (category && !(await hasCategory(c.env, inDash(c), category))) return c.json({ error: "category" }, 400);
	await c.env.DB.batch([
		c.env.DB.prepare(`UPDATE sender_categories SET category = ? WHERE from_address = ? AND domain = ? AND ${section(c)}`).bind(category, from, domain),
		c.env.DB.prepare(`UPDATE emails SET category = ? WHERE outgoing = 0 AND from_address = ? AND (? = '' OR domain = ?) AND ${section(c)}`).bind(category || null, from, domain, domain),
	]);
	return c.body(null, 204);
});
/** Forgotten: new mail is sorted by itself again, the mail that is here stays as it is. */
rules.delete("/senders", async (c) => {
	const { from_address: from = "", domain = "" } = await c.req.json<Record<string, string>>();
	await c.env.DB.prepare(`DELETE FROM sender_categories WHERE from_address = ? AND domain = ? AND ${section(c)}`).bind(from, domain).run();
	return c.body(null, 204);
});

rules.post("/", async (c) => {
	const rule = await parse(c.env, await c.req.json().catch(() => null), inDash(c));
	if (typeof rule === "string") return c.json({ error: rule }, 400);
	if ((await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM rules WHERE ${section(c)}`).first<number>("n"))! >= MAX_RULES) return c.json({ error: "many" }, 409);
	const columns = Object.keys(rule);
	const id = await c.env.DB.prepare(`INSERT INTO rules (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")}) RETURNING id`).bind(...Object.values(rule)).first<number>("id");
	return c.json({ id }, 201);
});

rules.put("/:id", async (c) => {
	const dash = await c.env.DB.prepare("SELECT dash FROM rules WHERE id = ?").bind(Number(c.req.param("id"))).first<number>("dash");
	if (dash === null) return c.json({ error: "Not found" }, 404);
	const rule = await parse(c.env, await c.req.json().catch(() => null), dash);
	if (typeof rule === "string") return c.json({ error: rule }, 400);
	const { meta } = await c.env.DB.prepare(`UPDATE rules SET ${Object.keys(rule).map((column) => `${column} = ?`).join(", ")} WHERE id = ?`).bind(...Object.values(rule), Number(c.req.param("id"))).run();
	return meta.changes ? c.body(null, 204) : c.json({ error: "Not found" }, 404);
});

rules.delete("/:id", async (c) => {
	await c.env.DB.prepare("DELETE FROM rules WHERE id = ?").bind(Number(c.req.param("id"))).run();
	return c.body(null, 204);
});

/** What a rule that is being written fits in the inbox now: how many mails, and the newest. */
rules.post("/preview", async (c) => {
	const rule = await parse(c.env, await c.req.json().catch(() => null), inDash(c), true);
	if (typeof rule === "string") return c.json({ error: rule }, 400);
	const { sql, values } = fitting(rule, "folder = 'inbox'", []);
	const [count, newest] = await c.env.DB.batch<any>([
		c.env.DB.prepare(`SELECT COUNT(*) AS n FROM emails WHERE ${sql}`).bind(...values),
		c.env.DB.prepare(`SELECT id, from_address, subject, received_at FROM emails WHERE ${sql} ORDER BY received_at DESC LIMIT 5`).bind(...values),
	]);
	return c.json({ count: count!.results[0].n, emails: newest!.results });
});

/** What fits these conditions in the inbox now goes to the trash, once: no rule is kept. Answers the ids, so it can be undone. */
rules.post("/trash", async (c) => {
	const rule = await parse(c.env, await c.req.json().catch(() => null), inDash(c), true);
	if (typeof rule === "string") return c.json({ error: rule }, 400);
	const { sql, values } = fitting(rule, "folder = 'inbox'", []);
	const { results } = await c.env.DB.prepare(`UPDATE emails SET folder = 'trash' WHERE ${sql} RETURNING id`).bind(...values).all<{ id: number }>();
	return c.json({ ids: results.map((row) => row.id) });
});

/**
 * The rule on what is in the inbox now. Answers how many mails it fitted. For several rules: first each with ?part=sort,
 * in order, then with ?part=move, the last first: a mail that has moved is no longer in the inbox for the next rule.
 */
rules.post("/:id/run", async (c) => {
	const rule = await c.env.DB.prepare("SELECT * FROM rules WHERE id = ?").bind(Number(c.req.param("id"))).first<Rule>();
	if (!rule) return c.json({ error: "Not found" }, 404);
	const part = c.req.query("part");
	const statements = ruleStatements(c.env, { ...rule, ...(part === "sort" && { folder: null }), ...(part === "move" && { label_id: null, category: null, star: 0, mark_read: 0 }) }, "folder = 'inbox'");
	if (!statements.length) return c.json({ count: 0 });
	return c.json({ count: (await c.env.DB.batch(statements)).at(-1)!.meta.changes });
});
