import PostalMime, { type Address } from "postal-mime";
import { classify } from "./classify";
import { hasCategory } from "./folders";
import { announce } from "./push";
import { newMailRules } from "./rules";
import { htmlToText, messageIds, searchable, subjectKey } from "./text";

export interface Job {
	rawKey: string;
	to: string;
	from: string;
	size: number;
	receivedAt: string;
	/** Mail of the second section (src/dash.ts). */
	dash?: boolean;
	read?: boolean;
}

export interface StoredAttachment {
	key: string;
	name: string;
	type: string;
	size: number;
	contentId: string | null;
}

// A D1 row holds at most 2,000,000 bytes. Longer bodies are cut; the .eml in R2 keeps the whole message.
const MAX_TEXT_BYTES = 400_000;
const MAX_HTML_BYTES = 1_200_000;
const MAX_HEADER_BYTES = 4_000;
const MAX_REFERENCES_BYTES = 20_000;
const MAX_SEARCH_BYTES = 150_000;

const encoder = new TextEncoder();

export function domainOf(address: string): string {
	return address.slice(address.lastIndexOf("@") + 1).trim().toLowerCase();
}

export async function forwardAddress(env: Env, to: string): Promise<string | null> {
	const row = await env.DB.prepare("SELECT forward_to, receives FROM domains WHERE domain = ?").bind(domainOf(to)).first<{ forward_to: string | null; receives: string | null }>();
	// Not known yet to have come here: set up outside this app a moment ago. Known and empty: nobody wants it forwarded.
	return row?.forward_to ?? (row?.receives === "mailhive" ? null : env.DEFAULT_FORWARD || null);
}

/** Parses one queued message, keeps its attachments in R2 and its row in D1. Safe to run again for the same job. */
export async function store(job: Job, env: Env): Promise<void> {
	// Already here: the rules must not undo what people did with it since.
	if (await env.DB.prepare("SELECT 1 FROM emails WHERE raw_key = ?").bind(job.rawKey).first()) return;
	const object = await env.MAIL.get(job.rawKey);
	if (!object) throw new Error(`${job.rawKey} is not in R2`);
	const mail = await PostalMime.parse(await object.arrayBuffer());

	const folder = job.rawKey.replace(/^raw\//, "att/").replace(/\.eml$/, "");
	const attachments: StoredAttachment[] = [];
	for (const [index, file] of mail.attachments.entries()) {
		const content = typeof file.content === "string" ? encoder.encode(file.content) : file.content;
		const key = `${folder}/${index}`;
		const type = file.mimeType || "application/octet-stream";
		await env.MAIL.put(key, content, { httpMetadata: { contentType: type } });
		attachments.push({
			key,
			name: clip(file.filename, 255) ?? `attachment-${index + 1}`,
			type,
			size: content.byteLength,
			contentId: file.contentId ?? null,
		});
	}

	const from = clip(mail.from?.address || job.from, MAX_HEADER_BYTES)?.toLowerCase() ?? null;
	const domain = domainOf(job.to);
	const subject = clip(mail.subject, MAX_HEADER_BYTES);
	const text = clip(mail.text || (mail.html && htmlToText(mail.html)), MAX_TEXT_BYTES);
	const thread = await findThread(env, job, mail, from);
	const learned = await env.DB.prepare("SELECT category FROM sender_categories WHERE from_address = ? AND domain IN ('', ?) AND dash = ? ORDER BY domain DESC LIMIT 1").bind(from, domain, Number(job.dash ?? false)).first<string>("category");
	const answersUs = !!thread && !!(await env.DB.prepare("SELECT 1 FROM emails WHERE thread_id = ? AND outgoing = 1").bind(thread).first());
	const kind = learned ?? classify({ from, subject, text, html: mail.html, domain, headers: mail.headers, answersUs });
	const category = (await hasCategory(env, Number(job.dash ?? false), kind)) ? kind : null;
	const row = insertEmail(env, {
		raw_key: job.rawKey,
		domain,
		to_address: job.to.trim().toLowerCase(),
		from_address: from,
		from_name: clip(mail.from?.name, MAX_HEADER_BYTES),
		subject,
		message_id: clip(mail.messageId, MAX_HEADER_BYTES),
		in_reply_to: clip(mail.inReplyTo, MAX_HEADER_BYTES),
		references_header: clip(mail.references, MAX_REFERENCES_BYTES),
		text_body: text,
		html_body: clip(mail.html, MAX_HTML_BYTES),
		attachments: JSON.stringify(attachments),
		size: job.size,
		received_at: job.receivedAt,
		to_list: clip(addresses(mail.to), MAX_REFERENCES_BYTES),
		cc_list: clip(addresses(mail.cc), MAX_REFERENCES_BYTES),
		recipient_names: JSON.stringify(recipientNames(mail)),
		reply_to: clip(addresses(mail.replyTo), MAX_HEADER_BYTES),
		thread_id: thread ?? job.rawKey,
		dash: Number(job.dash ?? false),
		read: Number(job.read ?? false),
		category,
	});
	try {
		await env.DB.batch([row, ...(await newMailRules(env, job.rawKey, Number(job.dash ?? false)))]);
	} catch (error) {
		console.error("rules failed, stored without them", job.rawKey, error);
		await row.run();
	}
	await announce(env, job.rawKey);
}

const people = (list: Address[] | undefined) => (list ?? []).flatMap((entry) => entry.group ?? [entry]);
const addresses = (list: Address[] | undefined) =>
	people(list).flatMap((entry) => (entry.address ? [entry.address.toLowerCase()] : [])).join(", ");

/** What the sender calls the people in To and Cc, by address. */
function recipientNames(mail: { to?: Address[]; cc?: Address[] }): Record<string, string> {
	const named = [...people(mail.to), ...people(mail.cc)].slice(0, 100).flatMap(({ address, name }) => (address && name && !name.includes("@") ? [[address.toLowerCase(), name.slice(0, 100)]] : []));
	return Object.fromEntries(named);
}

const HEADER_BYTES = 64 * 1024;
/** The same for a mail that came before they were kept: read from the top of its .eml, then kept. */
export async function readRecipientNames(env: Env, id: number, rawKey: string): Promise<Record<string, string>> {
	const object = await env.MAIL.get(rawKey, { range: { offset: 0, length: HEADER_BYTES } });
	if (!object) return {};
	const top = await object.arrayBuffer();
	const end = /\r?\n\r?\n/.exec(new TextDecoder("latin1").decode(top))?.index; // a character for each byte
	const names = recipientNames(await PostalMime.parse(top.slice(0, end)));
	await env.DB.prepare("UPDATE emails SET recipient_names = ? WHERE id = ?").bind(JSON.stringify(names), id).run();
	return names;
}

export interface NewEmail {
	raw_key: string;
	domain: string;
	to_address: string;
	from_address: string | null;
	from_name: string | null;
	subject: string | null;
	text_body: string | null;
	[column: string]: string | number | null;
}

/** The only way a row gets into emails: its search columns are made here. */
export function insertEmail(env: Env, email: NewEmail): D1PreparedStatement {
	const from = [email.from_name, email.from_address].filter(Boolean).join(" ");
	const row: NewEmail = {
		...email,
		subject_key: subjectKey(email.subject),
		from_key: searchable(from),
		search_text: clip(searchable([email.subject, from, email.to_address, email.to_list, email.cc_list, email.text_body].filter(Boolean).join(" ")), MAX_SEARCH_BYTES),
	};
	const columns = Object.keys(row);
	return env.DB.prepare(`INSERT INTO emails (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")}) ON CONFLICT (raw_key) DO NOTHING`).bind(...Object.values(row));
}

/**
 * The conversation this mail belongs to: by the message ids it names, else as the answer to a mail sent from the same
 * address to the same person with the same subject in the last 30 days (Cloudflare writes its own Message-ID on what we send).
 */
async function findThread(env: Env, job: Job, mail: { inReplyTo?: string; references?: string; subject?: string }, from: string | null): Promise<string | null> {
	const domain = domainOf(job.to);
	const ids = [...messageIds(mail.inReplyTo), ...messageIds(mail.references).slice(-30)];
	const named =
		ids.length > 0 &&
		(await env.DB.prepare("SELECT thread_id FROM emails WHERE message_id IN (SELECT value FROM json_each(?)) AND domain = ? AND dash = ? AND thread_id IS NOT NULL ORDER BY received_at DESC LIMIT 1")
			.bind(JSON.stringify(ids), domain, Number(job.dash ?? false))
			.first<string>("thread_id"));
	if (named) return named;
	const subject = subjectKey(mail.subject);
	if (!subject || !from) return null;
	return env.DB.prepare(
		`SELECT thread_id FROM emails WHERE outgoing = 1 AND domain = ? AND dash = ? AND from_address = ? AND subject_key = ? AND received_at > ?
			AND instr(', ' || to_list || ', ' || coalesce(cc_list, '') || ', ', ', ' || ? || ', ') > 0
		ORDER BY received_at DESC LIMIT 1`,
	)
		.bind(domain, Number(job.dash ?? false), job.to.trim().toLowerCase(), subject, new Date(Date.parse(job.receivedAt) - 30 * 86_400_000).toISOString(), from)
		.first<string>("thread_id");
}

/** A mail that could not be read after every retry: listed with its envelope, so it is not lost silently. */
export async function storeFailed(job: Job, env: Env): Promise<void> {
	await insertEmail(env, {
		raw_key: job.rawKey,
		domain: domainOf(job.to),
		to_address: job.to.trim().toLowerCase(),
		from_address: job.from.toLowerCase(),
		from_name: null,
		subject: null,
		text_body: null,
		size: job.size,
		received_at: job.receivedAt,
		thread_id: job.rawKey,
		dash: Number(job.dash ?? false),
		read: Number(job.read ?? false),
		failed: 1,
	}).run();
}

/** Cut to a number of UTF-8 bytes, never in the middle of a character; empty = null. */
export function clip(value: string | null | undefined, maxBytes: number): string | null {
	if (!value) return null;
	const bytes = encoder.encode(value);
	if (bytes.length <= maxBytes) return value;
	// stream: true leaves out the bytes of a character that was cut.
	return new TextDecoder().decode(bytes.subarray(0, maxBytes), { stream: true });
}
