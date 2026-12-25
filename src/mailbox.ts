import { type Context, Hono } from "hono";
import { OutsideError } from "./ai";
import { type AppEnv, domainsOf, requireAdmin, visibleTo } from "./auth";
import { DELETE_BATCH, deleteEmails } from "./delete";
import { FOLDERS } from "./folders";
import { readRecipientNames, type StoredAttachment } from "./inbound";
import { searchSql } from "./search";
import { domainList } from "./text";
import { translate } from "./translate";

const PAGE = 50;
const UPDATE_MAX = 500;
const CLEAR_MAX = 5000;

export type EmailRecord = Record<string, unknown> & {
	id: number;
	domain: string;
	folder: string;
	outgoing: number;
	dash: number;
	to_address: string;
	from_address: string | null;
	from_name: string | null;
	subject: string | null;
	message_id: string | null;
	references_header: string | null;
	thread_id: string | null;
	to_list: string | null;
	cc_list: string | null;
	recipient_names: string | null;
	reply_to: string | null;
	html_body: string | null;
	text_body: string | null;
	received_at: string;
	raw_key: string;
	attachments: StoredAttachment[];
};

/** A mail the user may not read answers like one that does not exist. */
export async function findEmail(c: Context<AppEnv>, id: number): Promise<EmailRecord | null> {
	const visible = visibleTo(c.var.user);
	const row = await c.env.DB.prepare(`SELECT * FROM emails WHERE id = ? AND ${visible.sql}`)
		.bind(id, ...visible.values)
		.first<EmailRecord & { attachments: string }>();
	return row && { ...row, attachments: JSON.parse(row.attachments) as StoredAttachment[] };
}

export const mailbox = new Hono<AppEnv>();

/** ?dash=1: the mail of the Dash, else ours. */
export const inDash = (c: Context<AppEnv>) => Number(c.req.query("dash") === "1");
export const section = (c: Context<AppEnv>) => `dash = ${inDash(c)}`;

/** Domains the user may read that have mail, of ours and of the Dash: number of mails, and of unread ones in the inbox. */
mailbox.get("/domains", async (c) => {
	const visible = visibleTo(c.var.user);
	const { results } = await c.env.DB.prepare(
		`SELECT domain, dash, COUNT(*) AS total, SUM(folder = 'inbox' AND read = 0) AS unread FROM emails WHERE ${visible.sql} GROUP BY dash, domain ORDER BY domain`,
	)
		.bind(...visible.values)
		.all();
	return c.json(results);
});

/**
 * Newest first. ?folder= lists conversations by their last mail in that folder (default inbox), ?label= those with a
 * label; folder "starred" and ?q= (src/search.ts) list single mails. All but the folder itself leave out spam and trash.
 * &dash=1 &domain=a.com,b.com &category= &filter=unread,unanswered,starred,files &cursor= (nextCursor of the page before).
 */
mailbox.get("/emails", async (c) => {
	const visible = visibleTo(c.var.user);
	const where = [visible.sql, section(c)];
	const values: (string | number)[] = [...visible.values];
	const and = (sql: string, ...bound: (string | number)[]) => {
		where.push(sql);
		values.push(...bound);
	};

	const domain = c.req.query("domain");
	if (domain) and("domain IN (SELECT value FROM json_each(?))", domainList(domain));
	const folder = c.req.query("folder") || "inbox";
	const q = c.req.query("q")?.trim();
	if (q) {
		const search = searchSql(q);
		for (const sql of search.sql) where.push(sql);
		values.push(...search.values);
	}
	if (folder === "starred") and("starred = 1");
	const label = Number(c.req.query("label")) || 0;
	const flat = !!q || (folder === "starred" && !label);
	// Which mails of its conversation count for a row.
	const same = label ? "t.folder NOT IN ('spam', 'trash')" : "t.folder = emails.folder";
	if (label) and("thread_id IN (SELECT thread_id FROM thread_labels WHERE label_id = ?)", label);
	const category = c.req.query("category");
	if (category) and("category = ?", category);
	const any = (condition: string) => (flat ? condition : `EXISTS (SELECT 1 FROM emails AS t WHERE (t.id = emails.id OR t.thread_id = emails.thread_id) AND ${same} AND t.${condition})`);
	for (const filter of (c.req.query("filter") ?? "").split(",")) {
		if (filter === "unread") and(any("read = 0"));
		if (filter === "starred") and(any("starred = 1"));
		if (filter === "files") and(any("attachments <> '[]'"));
		if (filter === "unanswered") and("outgoing = 0 AND NOT EXISTS (SELECT 1 FROM emails AS t WHERE t.thread_id = emails.thread_id AND t.outgoing = 1 AND t.received_at >= emails.received_at)");
	}
	if (label && !q) {
		and("folder NOT IN ('spam', 'trash')");
		and("NOT EXISTS (SELECT 1 FROM emails AS t WHERE t.thread_id = emails.thread_id AND t.folder NOT IN ('spam', 'trash') AND (t.folder <> 'sent', t.received_at, t.id) > (emails.folder <> 'sent', emails.received_at, emails.id))"); // our answer only stands for it when nothing else does: moving the row must move their mail
	} else if (flat) {
		if (folder === "spam" || folder === "trash") and("folder = ?", folder);
		else and("folder NOT IN ('spam', 'trash')");
	} else {
		and("folder = ?", folder);
		and("NOT EXISTS (SELECT 1 FROM emails AS newer WHERE newer.thread_id = emails.thread_id AND newer.folder = emails.folder AND (newer.received_at, newer.id) > (emails.received_at, emails.id))");
	}
	const cursor = c.req.query("cursor");
	if (cursor) {
		const [receivedAt = "", id = ""] = cursor.split("_");
		and("(received_at, id) < (?, ?)", receivedAt, Number(id) || 0);
	}

	const thread = "FROM emails AS t WHERE t.thread_id = emails.thread_id";
	const { results } = await c.env.DB.prepare(
		`SELECT id, domain, folder, category, outgoing, read, starred, to_address, from_address, from_name, subject, substr(text_body, 1, 200) AS preview,
			(SELECT json_group_array(label_id) FROM thread_labels WHERE thread_id = emails.thread_id) AS labels,
			json_array_length(attachments) AS attachment_count, failed, received_at,
			(SELECT COUNT(*) ${thread} AND (t.folder = emails.folder OR t.folder NOT IN ('spam', 'trash'))) AS thread_count,
			(SELECT COUNT(*) ${thread} AND ${same} AND t.read = 0) AS thread_unread,
			(SELECT json_group_array(DISTINCT iif(t.outgoing = 1, '', coalesce(nullif(t.from_name, ''), t.from_address, ''))) ${thread} AND (t.folder = emails.folder OR t.folder NOT IN ('spam', 'trash'))) AS people,
			EXISTS (SELECT 1 FROM drafts WHERE drafts.thread_id = emails.thread_id AND user_id = ?) AS has_draft
		FROM emails WHERE ${where.join(" AND ")} ORDER BY received_at DESC, id DESC LIMIT ?`,
	)
		.bind(c.var.user.id, ...values, PAGE + 1)
		.all<{ id: number; received_at: string; people: string; labels: string }>();
	const emails = results.slice(0, PAGE).map((row) => ({ ...row, people: JSON.parse(row.people) as string[], labels: JSON.parse(row.labels) as number[] }));
	const last = emails.at(-1);
	return c.json({ emails, nextCursor: results.length > PAGE && last ? `${last.received_at}_${last.id}` : null });
});

interface Update {
	ids: number[];
	thread: boolean;
	from: string | null;
	read?: number;
	starred?: number;
	folder?: string;
}

function parseUpdate(body: any): Update | null {
	const ids: unknown = body?.ids;
	if (!Array.isArray(ids) || ids.length === 0 || ids.length > UPDATE_MAX || !ids.every(Number.isSafeInteger)) return null;
	const update: Update = { ids, thread: body.thread === true, from: typeof body.from === "string" ? body.from : null };
	if (typeof body.read === "boolean") update.read = Number(body.read);
	if (typeof body.starred === "boolean") update.starred = Number(body.starred);
	if (typeof body.folder === "string") update.folder = body.folder;
	return update.read === undefined && update.starred === undefined && update.folder === undefined ? null : update;
}

/**
 * {ids, read?, starred?, folder?}. thread: true = every mail of their conversations; from = only those in this folder.
 * Answers the ids that were changed, so a move can be undone.
 */
mailbox.post("/emails/update", async (c) => {
	const update = parseUpdate(await c.req.json().catch(() => null));
	if (!update) return c.json({ error: "ids, and read, starred or folder" }, 400);
	const { folder } = update;
	if (folder !== undefined && !FOLDERS.includes(folder)) return c.json({ error: "folder: unknown" }, 400);
	const visible = visibleTo(c.var.user);
	const set: string[] = [];
	const values: (string | number)[] = [];
	if (update.read !== undefined) set.push(`read = ${update.read}`);
	if (update.starred !== undefined) set.push(`starred = ${update.starred}`);
	if (folder !== undefined) {
		// Sent mail has no place in the inbox, received mail none in sent.
		set.push(folder === "inbox" ? "folder = iif(outgoing = 1, 'sent', 'inbox')" : folder === "sent" ? "folder = iif(outgoing = 1, 'sent', folder)" : "folder = ?");
		if (folder !== "inbox" && folder !== "sent") values.push(folder);
	}
	const list = "(SELECT value FROM json_each(?))";
	const ids = JSON.stringify(update.ids);
	let which = `id IN ${list}`;
	values.push(ids);
	if (update.thread) {
		which = `(${which} OR thread_id IN (SELECT thread_id FROM emails WHERE id IN ${list} AND ${visible.sql}))`;
		values.push(ids, ...visible.values);
	}
	if (update.from) values.push(update.from);
	const { results } = await c.env.DB.prepare(`UPDATE emails SET ${set.join(", ")} WHERE ${which} ${update.from ? "AND folder = ?" : ""} AND ${visible.sql} RETURNING id`)
		.bind(...values, ...visible.values)
		.all<{ id: number }>();
	return c.json({ ids: results.map((row) => row.id) });
});

const idList = (value: unknown, max: number): number[] | null => (Array.isArray(value) && value.length <= max && value.every(Number.isSafeInteger) ? value : null);

/** {ids, add: [label], remove: [label]}: on the whole conversations. */
mailbox.post("/emails/labels", async (c) => {
	const body = await c.req.json<Record<string, unknown>>().catch(() => null);
	const [ids, add, remove] = [idList(body?.ids, UPDATE_MAX), idList(body?.add ?? [], 50), idList(body?.remove ?? [], 50)];
	if (!ids?.length || !add || !remove) return c.json({ error: "ids, add, remove" }, 400);
	const visible = visibleTo(c.var.user);
	const threads = `SELECT thread_id FROM emails WHERE id IN (SELECT value FROM json_each(?)) AND thread_id IS NOT NULL AND ${visible.sql}`;
	const bound = [JSON.stringify(ids), ...visible.values];
	await c.env.DB.batch([
		// Added first: the label that goes may be why the user sees the mail.
		c.env.DB.prepare(`INSERT OR IGNORE INTO thread_labels (thread_id, label_id) SELECT t.thread_id, labels.id FROM (${threads}) AS t JOIN labels ON labels.id IN (SELECT value FROM json_each(?)) AND labels.dash = (SELECT dash FROM emails WHERE emails.thread_id = t.thread_id LIMIT 1)`).bind(...bound, JSON.stringify(add)),
		c.env.DB.prepare(`DELETE FROM thread_labels WHERE label_id IN (SELECT value FROM json_each(?)) AND thread_id IN (${threads})`).bind(JSON.stringify(remove), ...bound),
	]);
	return c.body(null, 204);
});

/**
 * {ids, category} ("" = none): a correction. It is remembered for their senders, and the mail these already sent changes with it, in the same section.
 * Who has only some domains teaches only the domains of these mails; a mail they see by its label alone changes alone,
 * so who reads only labels teaches nothing.
 */
mailbox.post("/emails/category", async (c) => {
	const body = await c.req.json<{ ids?: unknown; category?: string }>().catch(() => null);
	const ids = idList(body?.ids, UPDATE_MAX);
	const category = body?.category;
	if (!ids?.length || typeof category !== "string") return c.json({ error: "ids, category" }, 400);
	// Only the sections that have the category.
	const { results: sections } = await c.env.DB.prepare("SELECT DISTINCT dash FROM categories WHERE ? = '' OR (key = ? AND hidden = 0)").bind(category, category).all<{ dash: number }>();
	if (!sections.length) return c.json({ error: "ids, category" }, 400);
	const { user } = c.var;
	const [visible, own] = [visibleTo(user), domainsOf(user)];
	const scope = user.role === "domains" ? "domain" : "''";
	const these = `id IN (SELECT value FROM json_each(?)) AND dash IN (${sections.map((s) => s.dash).join()})`;
	const picked = `SELECT DISTINCT from_address, ${scope}, dash FROM emails WHERE ${these} AND outgoing = 0 AND from_address IS NOT NULL AND ${user.role === "labels" ? "0" : own.sql}`;
	const bound = [JSON.stringify(ids), ...own.values];
	const [, updated] = await c.env.DB.batch([
		c.env.DB.prepare(`INSERT OR REPLACE INTO sender_categories (from_address, domain, dash, category) SELECT *, ? FROM (${picked})`).bind(category, ...bound),
		c.env.DB.prepare(`UPDATE emails SET category = ? WHERE outgoing = 0 AND ${visible.sql} AND ((from_address, ${scope}, dash) IN (${picked}) OR (${these}))`).bind(category || null, ...visible.values, ...bound, JSON.stringify(ids)),
	]);
	return c.json({ count: updated!.meta.changes });
});

/**
 * Empties a category of the inbox: {category, dash, domain?: "a.com,b.com", to: "trash" | "archive"} moves up to 5,000 mails and
 * answers their ids; call until there are none. Without to: only {count}.
 */
mailbox.post("/emails/category/clear", async (c) => {
	const body = await c.req.json<{ category?: unknown; dash?: unknown; domain?: unknown; to?: unknown }>().catch(() => null);
	const to = body?.to;
	if (typeof body?.category !== "string" || !body.category || (to !== undefined && to !== "trash" && to !== "archive")) return c.json({ error: "category; to: trash or archive" }, 400);
	const domain = typeof body.domain === "string" ? body.domain : "";
	const visible = visibleTo(c.var.user);
	const where = `folder = 'inbox' AND outgoing = 0 AND category = ? AND dash = ? AND (? = '' OR domain IN (SELECT value FROM json_each(?))) AND ${visible.sql}`;
	const values = [body.category, Number(body.dash === true), domain, domainList(domain), ...visible.values];
	if (!to) return c.json({ count: await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM emails WHERE ${where}`).bind(...values).first<number>("n") });
	const { results } = await c.env.DB.prepare(`UPDATE emails SET folder = ? WHERE id IN (SELECT id FROM emails WHERE ${where} LIMIT ${CLEAR_MAX}) RETURNING id`).bind(to, ...values).all<{ id: number }>();
	return c.json({ ids: results.map((row) => row.id) });
});

/** For good, only from the trash: {ids} = these conversations, {all: true, dash, domain?: "a.com,b.com"} = up to 100 mails; call until deleted is 0. */
mailbox.post("/emails/delete", requireAdmin, async (c) => {
	const body = await c.req.json<{ ids?: unknown; all?: unknown; dash?: unknown; domain?: unknown }>().catch(() => null);
	if (body?.all === true) {
		const domain = typeof body.domain === "string" ? body.domain : "";
		return c.json({ deleted: await deleteEmails(c.env, "folder = 'trash' AND dash = ? AND (? = '' OR domain IN (SELECT value FROM json_each(?)))", Number(body.dash === true), domain, domainList(domain)) });
	}
	const ids = body?.ids;
	if (!Array.isArray(ids) || ids.length > DELETE_BATCH || !ids.every(Number.isSafeInteger)) return c.json({ error: "ids" }, 400);
	const list = JSON.stringify(ids);
	return c.json({
		deleted: await deleteEmails(c.env, "folder = 'trash' AND (id IN (SELECT value FROM json_each(?)) OR thread_id IN (SELECT thread_id FROM emails WHERE id IN (SELECT value FROM json_each(?))))", list, list),
	});
});

const emailId = (c: Context<AppEnv>) => Number(c.req.param("id")) || 0;

mailbox.get("/emails/:id", async (c) => {
	const email = await findEmail(c, emailId(c));
	if (!email) return c.json({ error: "Not found" }, 404);
	const { search_text, subject_key, from_key, recipient_names, ...rest } = email;
	const names = recipient_names ? JSON.parse(recipient_names) : email.outgoing ? {} : await readRecipientNames(c.env, email.id, email.raw_key).catch(() => ({}));
	return c.json({ ...rest, names });
});

/** {to: "vi" | "en"} */
mailbox.post("/emails/:id/translate", async (c) => {
	const email = await findEmail(c, emailId(c));
	if (!email) return c.json({ error: "Not found" }, 404);
	const to = (await c.req.json<{ to?: unknown }>().catch(() => null))?.to;
	if (to !== "vi" && to !== "en") return c.json({ error: "to: vi or en" }, 400);
	try {
		return c.json(await translate(c.env, email, to));
	} catch (error) {
		if (!(error instanceof OutsideError)) throw error;
		console.error("outside AI", error.message);
		return c.json({ error: "The outside AI did not answer" }, 502);
	}
});

/** The conversation of a mail, oldest first, without bodies, and the user's drafts in it. */
mailbox.get("/emails/:id/thread", async (c) => {
	const visible = visibleTo(c.var.user);
	const opened = await c.env.DB.prepare(`SELECT id, thread_id, folder FROM emails WHERE id = ? AND ${visible.sql}`)
		.bind(emailId(c), ...visible.values)
		.first<{ id: number; thread_id: string | null; folder: string }>();
	if (!opened) return c.json({ error: "Not found" }, 404);
	const [emails, drafts, labels] = await c.env.DB.batch<any>([
		c.env.DB.prepare(
			`SELECT id, domain, folder, category, outgoing, read, starred, to_address, from_address, from_name, subject, substr(text_body, 1, 200) AS preview,
				json_array_length(attachments) AS attachment_count, failed, received_at
			FROM emails WHERE (id = ? OR thread_id = ?) AND (folder = ? OR folder NOT IN ('spam', 'trash')) AND ${visible.sql} ORDER BY received_at, id`,
		).bind(opened.id, opened.thread_id, opened.folder, ...visible.values),
		c.env.DB.prepare("SELECT id, mode, to_list, substr(text, 1, 200) AS preview, updated_at FROM drafts WHERE thread_id = ? AND user_id = ? ORDER BY updated_at").bind(opened.thread_id, c.var.user.id),
		c.env.DB.prepare("SELECT label_id FROM thread_labels WHERE thread_id = ?").bind(opened.thread_id),
	]);
	return c.json({ emails: emails!.results, drafts: drafts!.results, labels: labels!.results.map((row) => row.label_id) });
});

/** Always a download, never opened as a page of this site: the file comes from a stranger. */
export function download(c: Context<AppEnv>, body: ReadableStream, name: string) {
	return c.body(body, 200, {
		"Content-Type": "application/octet-stream",
		"Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)}`,
		"X-Content-Type-Options": "nosniff",
	});
}

mailbox.get("/emails/:id/attachments/:index", async (c) => {
	const file = (await findEmail(c, emailId(c)))?.attachments[Number(c.req.param("index"))];
	const object = file && (await c.env.MAIL.get(file.key));
	return object ? download(c, object.body, file.name) : c.json({ error: "Not found" }, 404);
});

/** The message exactly as it came in. */
mailbox.get("/emails/:id/raw", async (c) => {
	const email = await findEmail(c, emailId(c));
	const object = email && (await c.env.MAIL.get(email.raw_key));
	return object ? download(c, object.body, `${email.subject || "mail"}.eml`) : c.json({ error: "Not found" }, 404);
});
