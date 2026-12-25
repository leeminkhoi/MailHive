import { type Context, Hono } from "hono";
import { type AppEnv, domainsOf, requireSender } from "./auth";
import { deleteDrafts } from "./delete";
import { clip, domainOf, insertEmail, type StoredAttachment } from "./inbound";
import { type EmailRecord, findEmail } from "./mailbox";
import { embed, escapeHtml, htmlToText, isAddress, messageIds, parseAddresses } from "./text";

// Cloudflare takes 25 MiB, 50 addresses and 32 files per mail; files grow by a third on the way.
const MAX_FILES_BYTES = 18_000_000;
const MAX_FILES = 32;
const MAX_RECIPIENTS = 50;
const MAX_HTML = 500_000;
const MAX_REFERENCES_HEADER = 2_000;
const MAILS_PER_HOUR = 60; // per user
const SENDING_MS = 10 * 60_000; // after this, a send whose end nobody saw may be tried again

type Mode = "new" | "reply" | "reply_all" | "forward";

interface Draft {
	id: string;
	user_id: number;
	mode: Mode;
	original_id: number | null;
	thread_id: string | null;
	from_address: string;
	to_list: string;
	cc_list: string;
	bcc_list: string;
	subject: string;
	html: string;
	text: string;
	quote: number;
	attachments: string;
	sending_at: string | null;
	updated_at: string;
}

/** Writing and sending mail. Every query is limited to the user's own drafts. */
export const drafts = new Hono<AppEnv>();
drafts.use(requireSender);

const now = () => new Date().toISOString();
const find = (c: Context<AppEnv>) => c.env.DB.prepare("SELECT * FROM drafts WHERE id = ? AND user_id = ?").bind(c.req.param("id") ?? "", c.var.user.id).first<Draft>();
const present = ({ user_id, thread_id, ...draft }: Draft) => ({
	...draft,
	quote: draft.quote === 1,
	attachments: (JSON.parse(draft.attachments) as StoredAttachment[]).map(({ key, name, type, size }) => ({ id: key.split("/").at(-1), name, type, size })),
});

interface Sender {
	domain: string;
	sender_name: string | null;
	sender_local: string | null;
	signature: string | null;
}
/** The domains this user may send from: those they work for, with sending on. */
async function senders(c: Context<AppEnv>, domain = ""): Promise<Sender[]> {
	const own = domainsOf(c.var.user);
	const { results } = await c.env.DB.prepare(
		`SELECT domain, sender_name, sender_local, signature FROM domains WHERE sending = 'on' AND zone_id IS NOT NULL AND (? = '' OR domain = ?) AND ${own.sql} ORDER BY domain`,
	)
		.bind(domain, domain, ...own.values)
		.all<Sender>();
	return results;
}
/** The same HTML the editor makes of it, so the page can find and replace it. */
const signatureHtml = (sender: Sender | undefined) => (sender?.signature ? `<p>${escapeHtml(sender.signature).replace(/\r?\n/g, "<br>")}</p>` : "");

drafts.get("/senders", async (c) => c.json((await senders(c)).map((s) => ({ domain: s.domain, name: s.sender_name, local: s.sender_local, signature: signatureHtml(s) }))));

drafts.get("/", async (c) => {
	const { results } = await c.env.DB.prepare(
		`SELECT id, mode, from_address, to_list, subject, substr(text, 1, 200) AS preview, json_array_length(attachments) AS attachment_count, sending_at, updated_at
		FROM drafts WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200`,
	)
		.bind(c.var.user.id)
		.all();
	return c.json(results);
});

const prefixed = (prefix: "Re" | "Fwd", subject: string | null) => (new RegExp(prefix === "Re" ? "^\\s*re\\s*:" : "^\\s*(?:fwd?)\\s*:", "i").test(subject ?? "") ? subject! : `${prefix}: ${subject ?? ""}`);

/** Our address in a mail, and whom an answer goes to. */
function answer(original: EmailRecord, all: boolean) {
	const ours = original.outgoing ? original.from_address! : original.to_address;
	const list = (value: string | null) => parseAddresses(value ?? "").good.filter((address) => address !== ours);
	const replyTo = list(original.reply_to);
	const to = original.outgoing ? list(original.to_list) : replyTo.length ? replyTo : list(original.from_address);
	if (all && !original.outgoing) to.push(...list(original.to_list).filter((address) => !to.includes(address)));
	const cc = all ? list(original.cc_list).filter((address) => !to.includes(address)) : [];
	return { ours, to, cc };
}

/** {mode, original_id} or {mode: "new", domain?}: makes a draft that is ready to be written in. */
drafts.post("/", async (c) => {
	const body = await c.req.json<{ mode?: Mode; original_id?: unknown; domain?: unknown }>().catch(() => null);
	const mode = body?.mode;
	if (!mode || !["new", "reply", "reply_all", "forward"].includes(mode)) return c.json({ error: "mode: new, reply, reply_all or forward" }, 400);
	const id = crypto.randomUUID();
	const draft: Draft = { id, user_id: c.var.user.id, mode, original_id: null, thread_id: null, from_address: "", to_list: "", cc_list: "", bcc_list: "", subject: "", html: "", text: "", quote: 1, attachments: "[]", sending_at: null, updated_at: now() };

	if (mode === "new") {
		const all = await senders(c);
		const sender = all.find((s) => s.domain === body.domain) ?? (all.length === 1 ? all[0] : undefined); // with several, the writer chooses
		draft.from_address = `${sender?.sender_local ?? ""}@${sender?.domain ?? ""}`;
		draft.html = `<p></p>${signatureHtml(sender)}`;
	} else {
		const original = await findEmail(c, Number(body.original_id) || 0);
		if (!original) return c.json({ error: "Not found" }, 404);
		const { ours, to, cc } = answer(original, mode === "reply_all");
		draft.original_id = original.id;
		draft.thread_id = original.thread_id;
		draft.from_address = ours;
		draft.html = `<p></p>${signatureHtml((await senders(c, original.domain))[0])}`;
		if (mode === "forward") {
			draft.subject = prefixed("Fwd", original.subject);
			const files: StoredAttachment[] = [];
			for (const file of original.attachments.slice(0, MAX_FILES)) {
				// A copy: the original may be deleted before this is sent.
				const object = await c.env.MAIL.get(file.key);
				if (!object || files.reduce((sum, f) => sum + f.size, object.size) > MAX_FILES_BYTES) continue;
				const key = `att/draft/${id}/${crypto.randomUUID()}`;
				await c.env.MAIL.put(key, object.body);
				files.push({ ...file, key });
			}
			draft.attachments = JSON.stringify(files);
		} else {
			draft.subject = prefixed("Re", original.subject);
			draft.to_list = to.join(", ");
			draft.cc_list = cc.join(", ");
		}
	}
	const columns = Object.keys(draft);
	await c.env.DB.prepare(`INSERT INTO drafts (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).bind(...Object.values(draft)).run();
	return c.json(present(draft), 201);
});

drafts.get("/:id", async (c) => {
	const draft = await find(c);
	return draft ? c.json(present(draft)) : c.json({ error: "Not found" }, 404);
});

drafts.put("/:id", async (c) => {
	const body = await c.req.json<Record<string, unknown>>().catch(() => null);
	const fields = ["from_address", "to_list", "cc_list", "bcc_list", "subject", "html", "text"].map((name) => body?.[name]);
	if (!fields.every((value) => typeof value === "string" && value.length <= MAX_HTML)) return c.json({ error: "Too long, or a field is missing" }, 400);
	const { meta } = await c.env.DB.prepare(
		`UPDATE drafts SET from_address = ?, to_list = ?, cc_list = ?, bcc_list = ?, subject = ?, html = ?, text = ?, quote = ?, updated_at = ?, sending_at = NULL
		WHERE id = ? AND user_id = ? AND (sending_at IS NULL OR sending_at < ?)`,
	)
		.bind(...(fields as string[]), body!.quote === false ? 0 : 1, now(), c.req.param("id"), c.var.user.id, new Date(Date.now() - SENDING_MS).toISOString())
		.run();
	return meta.changes ? c.body(null, 204) : c.json({ error: "Not found" }, 404);
});

drafts.delete("/:id", async (c) => {
	await deleteDrafts(c.env, "id = ? AND user_id = ? AND (sending_at IS NULL OR sending_at < ?)", c.req.param("id"), c.var.user.id, new Date(Date.now() - SENDING_MS).toISOString());
	return c.body(null, 204);
});

/** The file is the request body. ?name= */
drafts.post("/:id/attachments", async (c) => {
	const draft = await find(c);
	if (!draft || draft.sending_at) return c.json({ error: "Not found" }, 404);
	const declared = Number(c.req.header("Content-Length") ?? 0);
	if (declared > MAX_FILES_BYTES) return c.json({ error: "Files too large" }, 413);
	const content = await c.req.arrayBuffer();
	const key = `att/draft/${draft.id}/${crypto.randomUUID()}`;
	const type = /^[\w.+-]+\/[\w.+-]+$/.exec(c.req.header("Content-Type") ?? "")?.[0] ?? "application/octet-stream";
	const name = (c.req.query("name") ?? "").replace(/[\u0000-\u001f/\\"]/g, "_").slice(0, 200) || "file";
	const file: StoredAttachment = { key, name, type, size: content.byteLength, contentId: null };
	await c.env.MAIL.put(key, content);
	// Limits checked where it is written: several files may arrive at once.
	const { meta } = await c.env.DB.prepare(
		`UPDATE drafts SET attachments = json_insert(attachments, '$[#]', json(?)), updated_at = ? WHERE id = ? AND user_id = ? AND sending_at IS NULL
			AND json_array_length(attachments) < ? AND (SELECT coalesce(sum(value ->> 'size'), 0) FROM json_each(attachments)) + ? <= ?`,
	)
		.bind(JSON.stringify(file), now(), draft.id, draft.user_id, MAX_FILES, file.size, MAX_FILES_BYTES)
		.run();
	if (!meta.changes) {
		await c.env.MAIL.delete(key);
		return c.json({ error: "Files too large" }, 413);
	}
	return c.json({ id: key.split("/").at(-1), name, type, size: file.size }, 201);
});

drafts.delete("/:id/attachments/:file", async (c) => {
	const draft = await find(c);
	const key = `att/draft/${draft?.id}/${c.req.param("file")}`;
	if (!draft || draft.sending_at) return c.json({ error: "Not found" }, 404);
	await c.env.DB.prepare("UPDATE drafts SET attachments = (SELECT json_group_array(json(value)) FROM json_each(attachments) WHERE value ->> 'key' <> ?), updated_at = ? WHERE id = ? AND sending_at IS NULL")
		.bind(key, now(), draft.id)
		.run();
	await c.env.MAIL.delete(key);
	return c.body(null, 204);
});

/** In English: most people written to are customers abroad. */
const when = (iso: string) => `${new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`;

/** The original below the answer, as HTML and as text. */
export function quoted(original: EmailRecord, mode: Mode): { html: string; text: string } {
	const reply = mode !== "forward";
	const name = original.from_name ? `${original.from_name} <${original.from_address}>` : (original.from_address ?? "");
	const text = original.text_body ?? (original.html_body ? htmlToText(original.html_body) : "");
	const html = original.html_body ? embed(original.html_body, reply) : `<div style="white-space:pre-wrap">${escapeHtml(text)}</div>`;
	if (reply) {
		const intro = `On ${when(original.received_at)}, ${name} wrote:`;
		return {
			html: `<br><div>${escapeHtml(intro)}</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${html}</blockquote>`,
			text: `\n\n${intro}\n${text.split("\n").map((line) => `> ${line}`).join("\n")}`,
		};
	}
	const lines = ["---------- Forwarded message ----------", `From: ${name}`, `Date: ${when(original.received_at)}`, `Subject: ${original.subject ?? ""}`, `To: ${original.to_list || original.to_address}`];
	return { html: `<br><div>${lines.map(escapeHtml).join("<br>")}</div><br>${html}`, text: `\n\n${lines.join("\n")}\n\n${text}` };
}

/** In-Reply-To and References; the oldest ids in the middle go first when it gets long. */
export function threadHeaders(original: Pick<EmailRecord, "message_id" | "references_header">): Record<string, string> {
	const [own] = messageIds(original.message_id);
	if (!own) return {};
	const ids = [...new Set([...messageIds(original.references_header), own])];
	while (ids.length > 2 && ids.join(" ").length > MAX_REFERENCES_HEADER) ids.splice(1, 1);
	const references = ids.join(" ");
	return { "In-Reply-To": own, References: references.length > MAX_REFERENCES_HEADER ? own : references };
}

/**
 * Sends the draft as saved, then turns it into a mail in "sent". It is claimed first, so two clicks send one mail; when
 * nobody can tell whether it went out it stays claimed for 10 minutes instead of being offered again at once.
 */
drafts.post("/:id/send", async (c) => {
	const { env, var: { user } } = c;
	const draft = await find(c);
	if (!draft) return c.json({ error: "Not found" }, 404);
	const refuse = (code: string, status: 400 | 403 | 409 | 429 | 502, detail?: string) => c.json({ error: code, detail }, status);

	const from = draft.from_address.trim().toLowerCase();
	if (!isAddress(from)) return refuse("from", 400);
	const domain = domainOf(from);
	const [sender] = await senders(c, domain);
	if (!sender) return refuse("domain", 403);
	const [to, cc, bcc] = [draft.to_list, draft.cc_list, draft.bcc_list].map(parseAddresses) as [ReturnType<typeof parseAddresses>, ReturnType<typeof parseAddresses>, ReturnType<typeof parseAddresses>];
	const bad = [...to.bad, ...cc.bad, ...bcc.bad];
	if (bad.length) return refuse("address", 400, bad.join(", ").slice(0, 200));
	if (to.good.length === 0) return refuse("recipient", 400);
	if (to.good.length + cc.good.length + bcc.good.length > MAX_RECIPIENTS) return refuse("recipients", 400);
	const subject = draft.subject.replace(/\s+/g, " ").trim();
	if (subject.length > 900) return refuse("subject", 400);

	const original = draft.original_id ? await findEmail(c, draft.original_id) : null;
	if (draft.original_id && !original && draft.quote) return refuse("original", 409);
	// An answer from another domain is a conversation of its own: whoever reads one domain must not see the other.
	const sameThread = original && draft.mode !== "forward" && original.domain === domain;

	// A new conversation belongs where the domain's mail comes in.
	const dash = sameThread ? original.dash : ((await env.DB.prepare("SELECT dash FROM emails WHERE domain = ? AND outgoing = 0 ORDER BY received_at DESC LIMIT 1").bind(domain).first<number>("dash")) ?? 0);

	const hour = new Date(Date.now() - 3_600_000).toISOString();
	const sent = await env.DB.prepare("SELECT COUNT(*) AS n FROM emails WHERE received_at > ? AND sent_by = ?").bind(hour, user.id).first<number>("n");
	if (sent! >= MAILS_PER_HOUR) return refuse("hourly", 429);

	const claimedAt = now();
	const claim = await env.DB.prepare("UPDATE drafts SET sending_at = ? WHERE id = ? AND updated_at = ? AND (sending_at IS NULL OR sending_at < ?)")
		.bind(claimedAt, draft.id, draft.updated_at, new Date(Date.now() - SENDING_MS).toISOString())
		.run();
	if (!claim.meta.changes) return refuse("sending", 409);
	const release = () => env.DB.prepare("UPDATE drafts SET sending_at = NULL WHERE id = ?").bind(draft.id).run();

	const quote = original && draft.quote ? quoted(original, draft.mode) : { html: "", text: "" };
	// Mail programs give an empty paragraph no height; the blank line the writer saw would be gone.
	const html = `${draft.html.replaceAll("<p></p>", "<p><br></p>")}${quote.html}`;
	const text = `${draft.text}${quote.text}`.trim();
	const files = JSON.parse(draft.attachments) as StoredAttachment[];
	const attachments: EmailAttachment[] = [];
	for (const file of files) {
		const object = await env.MAIL.get(file.key);
		if (!object) {
			await release();
			return refuse("file", 409, file.name);
		}
		const content = await object.arrayBuffer();
		const contentId = file.contentId?.replace(/^<|>$/g, "");
		const base = { content, filename: file.name, type: file.type };
		attachments.push(contentId && html.includes(`cid:${contentId}`) ? { ...base, disposition: "inline", contentId } : { ...base, disposition: "attachment" });
	}

	let messageId: string;
	try {
		const result = await env.EMAIL.send({
			from: sender.sender_name ? { email: from, name: sender.sender_name } : from,
			to: to.good,
			...(cc.good.length && { cc: cc.good }),
			...(bcc.good.length && { bcc: bcc.good }),
			subject: subject || "(no subject)",
			html,
			text: text || " ",
			...(sameThread && { headers: threadHeaders(original) }),
			...(attachments.length && { attachments }),
		});
		messageId = result.messageId;
	} catch (error) {
		const code = (error as { code?: unknown }).code;
		console.error("send failed", draft.id, code, error);
		if (typeof code !== "string" && !(error instanceof TypeError)) return refuse("unknown", 502);
		await release();
		return refuse(typeof code === "string" ? code : "E_VALIDATION_ERROR", 502, (error as Error).message.slice(0, 300));
	}

	const rawKey = `sent/${draft.id}`;
	const save = () =>
		env.DB.batch([
			insertEmail(env, {
				raw_key: rawKey,
				domain,
				to_address: to.good.join(", "),
				from_address: from,
				from_name: sender.sender_name,
				subject,
				message_id: messageId && !messageId.startsWith("<") && messageId.includes("@") ? `<${messageId}>` : messageId,
				in_reply_to: sameThread ? original.message_id : null,
				references_header: sameThread ? (threadHeaders(original).References ?? null) : null,
				text_body: clip(text, 400_000),
				html_body: clip(html, 1_200_000),
				attachments: draft.attachments,
				size: new TextEncoder().encode(html).length + files.reduce((sum, file) => sum + file.size, 0),
				received_at: claimedAt,
				to_list: to.good.join(", "),
				cc_list: cc.good.join(", "),
				bcc_list: bcc.good.join(", "),
				thread_id: (sameThread && original.thread_id) || rawKey,
				dash,
				folder: "sent",
				outgoing: 1,
				read: 1,
				sent_by: user.id,
			}),
			env.DB.prepare("DELETE FROM drafts WHERE id = ?").bind(draft.id),
		]);
	try {
		await save().catch(save);
	} catch (error) {
		console.error("sent but not saved", draft.id, messageId, error);
		return refuse("unsaved", 502);
	}
	const id = await env.DB.prepare("SELECT id FROM emails WHERE raw_key = ?").bind(rawKey).first<number>("id");
	return c.json({ id });
});
