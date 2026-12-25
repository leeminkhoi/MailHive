import { applyD1Migrations, createExecutionContext, type D1Migration, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import { createSession } from "../src/auth";
import { classify } from "../src/classify";
import { quoted, threadHeaders } from "../src/drafts";
import { store } from "../src/inbound";
import worker from "../src/index";
import type { EmailRecord } from "../src/mailbox";
import { prune } from "../src/prune";
import { baseDomain, openQuote, subjectLike, suggest, tag, tagsOf, wordTag } from "../ui/tags";
import { readGmail } from "../ui/gmail";
import { parts } from "../src/translate";
import { embed, htmlToText, parseAddresses, subjectKey } from "../src/text";

// 1 Boss (admin), 2 Staff (a.com, may send), 3 Viewer (a.com, may not), 4 Other (b.com, may send)
beforeEach(async () => {
	await reset();
	await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS);
	await env.DB.batch([
		...[[1, "admin", 0], [2, "domains", 1], [3, "domains", 0], [4, "domains", 1]].map(([id, role, send]) =>
			env.DB.prepare("INSERT INTO users (id, email, name, role, password_hash, must_change, can_send, created_at) VALUES (?, ?, 'x', ?, 'x', 0, ?, '')").bind(id!, `u${id}@x.com`, role!, send!)),
		env.DB.prepare("INSERT INTO user_domains (user_id, domain) VALUES (2, 'a.com'), (2, 'off.com'), (3, 'a.com'), (4, 'b.com')"),
		env.DB.prepare("INSERT INTO domains (domain, zone_id, sending, sender_name, sender_local, signature) VALUES ('a.com', 'z', 'on', 'Shop A', 'info', 'Ann & Co\nShop A'), ('b.com', 'z', 'on', NULL, NULL, NULL), ('off.com', 'z', 'off', NULL, NULL, NULL)"),
	]);
	minute = 0;
	sent = [];
	fail = null;
	translator = capitals;
});

let minute = 0;
let sent: any[] = [];
let fail: Error | null = null;
/** Stands in for the model: numbered lines in capitals, plain text in <>. */
const capitals = (text: string) => (/^\d+\| /.test(text) ? text.toUpperCase() : `<${text}>`);
let translator: (text: string) => string | Promise<string> = capitals;
const testEnv = () => ({ ...env, EMAIL: { send: async (mail: any) => { if (fail) throw fail; sent.push(mail); return { messageId: `cf${sent.length}@cloudflare.net` }; } }, AI: { run: async (_: string, { messages }: any) => { if (fail) throw fail; return { choices: [{ message: { content: await translator(messages[1].content) } }] }; } } }) as unknown as Env;

/** A mail comes in through the same code as real mail. */
async function receive(headers: Record<string, string> = {}, { to = "Sales@a.com", body = "Xin chào", type = "text/plain" } = {}): Promise<number> {
	const all = { From: "Khach <buyer@c.com>", To: to, Subject: "Đơn hàng 1", "Message-ID": `<m${++minute}@c.com>`, "Content-Type": `${type}; charset=utf-8`, ...headers };
	const receivedAt = new Date(Date.now() - 3_600_000 * 48 + minute * 60_000).toISOString();
	const rawKey = `raw/${minute}.eml`;
	await env.MAIL.put(rawKey, `${Object.entries(all).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n${body}`);
	await store({ rawKey, to, from: "buyer@c.com", size: 10, receivedAt }, env);
	return (await env.DB.prepare("SELECT id FROM emails WHERE raw_key = ?").bind(rawKey).first<number>("id"))!;
}

async function call(user: number, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
	const raw = body instanceof Uint8Array;
	const request = new Request(`https://mail.test/api${path}`, {
		method,
		headers: { Cookie: `__Host-session=${await createSession(env, user)}`, "Content-Type": "application/json", ...headers },
		body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
	});
	return worker.fetch(request as Parameters<typeof worker.fetch>[0], testEnv(), createExecutionContext());
}
const json = async (user: number, method: string, path: string, body?: unknown) => (await call(user, method, path, body)).json<any>();
const list = async (user: number, query = "") => (await json(user, "GET", `/emails${query}`)).emails as any[];
const ids = async (user: number, query = "") => (await list(user, query)).map((e) => e.id);
const thread = async (user: number, id: number) => (await json(user, "GET", `/emails/${id}/thread`)).emails.map((e: any) => e.id);
const write = async (user: number, draft: any, change: object = {}) =>
	(await call(user, "PUT", `/drafts/${draft.id}`, { from_address: draft.from_address, to_list: draft.to_list, cc_list: draft.cc_list, bcc_list: draft.bcc_list, subject: draft.subject, html: "<p>Hi</p>", text: "Hi", quote: true, ...change })).status;
const send = (user: number, draft: any) => call(user, "POST", `/drafts/${draft.id}/send`, {});

it("tells what the sender calls the people it is for, also for a mail that came before that was kept", async () => {
	const id = await receive({ To: '"SHOP A" <Sales@a.com>, bob@d.com, "x@y.com" <x@y.com>', Cc: "=?utf-8?B?xJDDoG8=?= <dao@d.com>" });
	const names = { "sales@a.com": "SHOP A", "dao@d.com": "Đào" };
	expect((await json(2, "GET", `/emails/${id}`)).names).toEqual(names);
	await env.DB.prepare("UPDATE emails SET recipient_names = NULL WHERE id = ?").bind(id).run();
	expect(await json(2, "GET", `/emails/${id}`)).toMatchObject({ names, to_list: "sales@a.com, bob@d.com, x@y.com" });
	expect(await env.DB.prepare("SELECT recipient_names FROM emails WHERE id = ?").bind(id).first("recipient_names")).toBe(JSON.stringify(names));
	await env.DB.prepare("UPDATE emails SET recipient_names = NULL, raw_key = 'raw/gone.eml' WHERE id = ?").bind(id).run();
	expect((await json(2, "GET", `/emails/${id}`)).names).toEqual({});
});

it("translates what a mail says, for who may read it", async () => {
	const id = await receive({}, { body: "<style>p{}</style><p>Hello</p><p>Bye</p>", type: "text/html" });
	expect(await json(2, "POST", `/emails/${id}/translate`, { to: "vi" })).toEqual({ html: "<style>p{}</style><p>HELLO</p><p>BYE</p>\n", cut: false });
	expect((await call(4, "POST", `/emails/${id}/translate`, { to: "vi" })).status).toBe(404);
	expect((await call(2, "POST", `/emails/${id}/translate`, { to: "xx" })).status).toBe(400);
	fail = new Error("down");
	expect((await call(2, "POST", `/emails/${id}/translate`, { to: "vi" })).status).toBe(500);
	fail = null;
	const long = await receive({}, { body: `${"word ".repeat(1200)}\n${"line\n".repeat(5000)}` });
	const { text, cut } = await json(2, "POST", `/emails/${long}/translate`, { to: "en" });
	expect(cut).toBe(true);
	expect(text.replace(/[<>\s]/g, "").length).toBeGreaterThan(15_000);
	const source = `\n${"a".repeat(6000)}\n\nb\n${"c\n".repeat(3000)}`;
	expect(parts(source).every((part) => part.length <= 2500)).toBe(true);
	expect(parts(source).join("").replace(/\n/g, "")).toBe(source.replace(/\n/g, ""));
});

it("leaves the links above a mail and the small print below it as they are", async () => {
	const translated = async (body: string, type = "text/html") => { const { html, text } = await json(2, "POST", `/emails/${await receive({}, { body, type })}/translate`, { to: "vi" }); return (html ?? text).trimEnd(); };
	const top = '<div style="display:none">soon</div><p><a href="x">View in browser</a></p><table><tr><td><a href="x">Shop</a></td><td><a href="x">Help</a></td></tr></table>';
	const bottom = '<p><a href="x">Centre</a> | <a href="y">Learn</a></p><p>Shop, 7 Main St, Reno, NV 89501</p><div>You are receiving this email because you signed up.</div><p>Some more law.</p><p>© 2026 Shop</p><p><a href="x">Unsubscribe</a></p>';
	const main = '<div style="display:none"><div>x</div></div><h1>Order sent</h1><p>Our privacy policy and terms have changed, and this line is long enough to be what the mail is about.</p><p><a href="x">See order</a></p>';
	expect(await translated(top + main + bottom)).toBe(top + main.replace(/>[^<]+/g, (words) => words.toUpperCase()) + bottom);
	// Only small print: then that is what it says. Far from the end it is no small print.
	expect(await translated("<p>© 2026 Shop</p>")).toBe("<p>© 2026 SHOP</p>");
	const early = `<p>Unsubscribe</p><p>${"word ".repeat(100).trim()}</p>`;
	expect(await translated(early)).toBe(early.replace(/>[^<]+/g, (words) => words.toUpperCase()));
	expect(await translated("Hello\nBye\nUnsubscribe: https://x.com", "text/plain")).toBe("<Hello\nBye>\nUnsubscribe: https://x.com");
	// What comes after a <pre> is no longer one.
	expect(await translated("<pre>a\nb</pre><p>c\nd</p>")).toBe("<pre>A\nB</pre><p>C D</p>");
});

it("changes only the words of an HTML mail", async () => {
	const translated = async (body: string) => (await json(2, "POST", `/emails/${await receive({}, { body, type: "text/html" })}/translate`, { to: "vi" })).html.trimEnd();
	const mail = (a: string, b: string, c: string, d: string, e: string) =>
		`<!DOCTYPE html><html><head><meta charset="iso-8859-1"><title>top</title><style>td > a { color: red }</style></head><body><!--[if mso]><p>office</p><![endif]--><![if !mso]><table width="600"><tr><td style="padding:9px" title="a > b">\n  ${a} <b>${b}</b>, ${c}<br><a href="https://x.com/?a=1&amp;b=2">${d}</a></td><td>&nbsp;12.50&nbsp;</td></tr></table><img alt="logo" src="cid:1"><p>https://x.com/abc</p><pre>${e}</pre></body></html>`;
	const source = mail("Ch&agrave;o", "Ann &amp; Bob", "đơn &lt;5&gt; ", "see it", "one\n\n  two");
	expect(await translated(source)).toBe(mail("CHÀO", "ANN &amp; BOB", "ĐƠN &lt;5&gt; ", "SEE IT", "ONE\n\n  TWO"));

	// What the model answers is only ever text.
	translator = (text) => text.replace("24.90", "24,90").toUpperCase();
	expect(await translated("<p>pay <b>$24.90</b> now</p>")).toBe("<p>PAY <b>$24.90</b> NOW</p>");
	translator = (text) => text.replace("hello", '<img src=x onerror="1">&amp;');
	expect(await translated("<p>hello</p>")).toBe('<p>&lt;img src=x onerror="1"&gt;&amp;amp;</p>');
	// Marks lost: asked again piece by piece. A line left out stays as it was.
	const asked: string[] = [];
	translator = (text) => (asked.push(text), text.toUpperCase().replace(/<\d>/g, "").replace(/^.*SKIP.*$/gm, ""));
	expect(await translated("<p>a <i>b</i> c</p><p>skip</p><p>d</p>")).toBe("<p>A <i>B</i> C</p><p>skip</p><p>D</p>");
	expect(asked).toEqual(["1| a <1>b <2>c\n2| skip\n3| d", "1| a\n2| b\n3| c\n4| skip"]);

	translator = capitals;
	const long = await receive({}, { body: `<p>${"word ".repeat(100)}</p>`.repeat(100), type: "text/html" });
	const { html, cut } = await json(2, "POST", `/emails/${long}/translate`, { to: "en" });
	expect(cut).toBe(true);
	expect(html.match(/WORD/g).length).toBeGreaterThan(3500);
	expect(html.match(/word/gi).length).toBe(10_000);
	// Strange HTML is answered too, in time; what the parser gives up on comes as plain text.
	for (const piece of ["<p", "<!--", "<style>", "<b>x", " ", "&nbsp;", "<"]) {
		const id = await receive({}, { body: `<p>a${piece.repeat(200_000 / piece.length)}b</p>`, type: "text/html" });
		const start = Date.now();
		const { html, text } = await json(2, "POST", `/emails/${id}/translate`, { to: "vi" });
		expect(html ?? text, piece).toBeTypeOf("string");
		expect(Date.now() - start, piece).toBeLessThan(8000);
	}
}, 60_000);

it("asks again when the model is stuck", async () => {
	const id = await receive({}, { body: "<p>hello</p>", type: "text/html" });
	let calls = 0;
	translator = (text) => (++calls === 1 ? new Promise(() => {}) : text.toUpperCase());
	expect((await json(2, "POST", `/emails/${id}/translate`, { to: "vi" })).html).toContain("<p>HELLO</p>");
	expect(calls).toBe(2);
}, 20_000);

it("translates with an outside AI once an admin has set one that works", async () => {
	const url = "https://ai.test/v1";
	const calls: { url: string; init: RequestInit; body: any }[] = [];
	let answer = (_: any) => new Response("bad key sk-secret-1234", { status: 401 });
	vi.stubGlobal("fetch", async (to: string, init: RequestInit) => {
		const body = JSON.parse(init.body as string);
		calls.push({ url: to, init, body });
		return answer(body);
	});
	try {
		const set = (user: number, body: object) => call(user, "PUT", "/admin/ai", body);
		const good = { url: `${url}/chat/completions`, model: "m1", key: "sk-secret-1234" };
		for (const method of ["GET", "PUT", "DELETE"]) expect((await call(2, method, "/admin/ai", method === "PUT" ? good : undefined)).status).toBe(403);
		for (const bad of [{ url: "http://ai.test/v1" }, { url: "x" }, { model: "" }, { key: "" }, { key: "a b c d e f g" }]) expect((await set(1, { ...good, ...bad })).status, JSON.stringify(bad)).toBe(400);
		expect(calls).toEqual([]);

		// Refused by the AI: nothing kept, and the key is not in the answer.
		const refused = await set(1, good);
		expect(refused.status).toBe(502);
		expect(await refused.text()).not.toContain("sk-secret-1234");
		expect(await json(1, "GET", "/admin/ai")).toBeNull();

		// A model that refuses reasoning_effort is asked again without it.
		answer = (body) => (body.reasoning_effort ? new Response("{}", { status: 400 }) : Response.json({ choices: [{ finish_reason: "stop", message: { content: `[${body.messages[1].content}]` } }] }));
		expect(await json(1, "PUT", "/admin/ai", good)).toEqual({ url, model: "m1", key_end: "1234", said: "[Hello, how are you today?]" });
		expect(await json(1, "GET", "/admin/ai")).toEqual({ url, model: "m1", key_end: "1234" });
		expect(JSON.stringify(await env.DB.prepare("SELECT * FROM ai").first())).not.toContain("sk-secret");

		const id = await receive({}, { body: "Hello" });
		const translate = () => call(2, "POST", `/emails/${id}/translate`, { to: "vi" });
		expect(await (await translate()).json()).toEqual({ text: "[Hello]", cut: false });
		expect(calls.at(-1)).toMatchObject({ url: `${url}/chat/completions`, init: { redirect: "manual", headers: { Authorization: "Bearer sk-secret-1234" } } });

		// The stored key serves another model, never another address.
		expect((await set(1, { url, model: "m2", key: "" })).status).toBe(200);
		expect((await set(1, { url: "https://evil.test/v1", model: "m2", key: "" })).status).toBe(400);

		// A cut answer or an error is no translation, and Workers AI does not step in unseen.
		answer = () => Response.json({ choices: [{ finish_reason: "length", message: { content: "half" } }] });
		expect((await translate()).status).toBe(502);
		answer = () => { throw new TypeError("network"); };
		expect((await translate()).status).toBe(502);

		expect((await call(1, "DELETE", "/admin/ai")).status).toBe(204);
		expect(await (await translate()).json()).toEqual({ text: "<Hello>", cut: false });
	} finally {
		vi.unstubAllGlobals();
	}
});

it("reads HTML as text, in time, whatever it holds", () => {
	expect(htmlToText("<style>p{}</style><title>t</title><p>Ch&agrave;o &#7841;&nbsp;b</p><!-- x -->a<br>b 1 < 2 &unknown;")).toBe("Chào ạ b\na\nb 1 < 2 &unknown;");
	for (const piece of ["<style", "<!--", "<a ", "<style>", "&#x", "<"]) htmlToText(piece.repeat(1_200_000 / piece.length));
	expect(embed('<html><head><style>p{}</style></head><body><p>x</p><script>1</script><img src="cid:1"></body></html>', true)).toBe("<p>x</p>");
	expect(embed('<body><style>p{}</style><img src="cid:1"></body>', false)).toBe('<style>p{}</style><img src="cid:1">');
	expect(parseAddresses("A@x.com, Ann <b@x.com>; a@x.com, nope, <c@x.com\r\nBcc: d@x.com>").good).toEqual(["a@x.com", "b@x.com"]);
	expect(subjectKey("Re: FWD: Đơn Hàng")).toBe("don hang");
});

it("a mail with only HTML has a preview and is found, with or without accents", async () => {
	const id = await receive({ Subject: "=?UTF-8?Q?=C4=90=C6=A1n?= gap" }, { body: "<p>C&agrave; ph&ecirc; s&#7919;a</p>", type: "text/html" });
	expect((await list(1))[0].preview).toBe("Cà phê sữa");
	for (const q of ["cà phê SỮA", "ca phe", "đơn", "don gap", "khach", "sales@a.com", "from:khach", 'subject:"don gap"', "to:sales", "is:unread phe", "after:2020-01-01"]) expect(await ids(1, `?q=${encodeURIComponent(q)}`), q).toEqual([id]);
	for (const q of ["is:read", "is:starred", "has:attachment", "from:nobody", "before:2020-01-01", "%"]) expect(await ids(1, `?q=${encodeURIComponent(q)}`), q).toEqual([]);
});

it("groups a conversation by message ids, inside one domain only", async () => {
	const first = await receive();
	const second = await receive({ "In-Reply-To": "<m1@c.com>", Subject: "other" });
	const third = await receive({ References: "<gone@c.com> <m1@c.com>" });
	const elsewhere = await receive({ "In-Reply-To": "<m1@c.com>" }, { to: "x@b.com" });
	const same = await receive(); // same subject and sender, but nothing says it is an answer
	expect(await thread(1, second)).toEqual([first, second, third]);
	expect(await thread(1, elsewhere)).toEqual([elsewhere]);
	expect(await ids(1)).toEqual([same, elsewhere, third]);
	const row = (await list(2)).find((e) => e.id === third);
	expect(row).toMatchObject({ thread_count: 3, thread_unread: 3, people: ["Khach"], has_draft: 0 });
});

it("reads, stars, moves and brings back conversations", async () => {
	const [a, b] = [await receive(), await receive({ "In-Reply-To": "<m1@c.com>" })];
	const other = await receive({ Subject: "z" });
	const update = (body: object, user = 2) => json(user, "POST", "/emails/update", body);
	expect(await json(2, "GET", "/folders")).toMatchObject({ labels: [], unread: { inbox: 3 }, categories: { person: 3 }, drafts: 0 });
	await update({ ids: [b], thread: true, read: true });
	expect((await json(2, "GET", "/folders?domain=a.com")).unread).toEqual({ inbox: 1 });
	await update({ ids: [a], starred: true });
	expect(await ids(2, "?folder=starred")).toEqual([a]);

	const moved = await update({ ids: [b], thread: true, from: "inbox", folder: "trash" });
	expect(moved.ids.sort()).toEqual([a, b]);
	expect(await ids(2)).toEqual([other]);
	expect(await ids(2, "?folder=trash")).toEqual([b]);
	expect(await ids(2, "?folder=starred")).toEqual([]);
	expect(await ids(2, "?q=don")).toEqual([]);
	await update({ ids: moved.ids, from: "trash", folder: "inbox" });
	expect(await ids(2)).toEqual([other, b]);

	for (const body of [{}, { ids: [a] }, { ids: ["1"], read: true }, { ids: [a], folder: "nowhere" }, { ids: [], read: true }]) expect((await call(2, "POST", "/emails/update", body)).status).toBe(400);
});

it("changes nothing in a domain the user may not read", async () => {
	const id = await receive();
	for (const body of [{ read: true }, { starred: true }, { folder: "trash" }, { folder: "trash", thread: true }]) expect(await json(4, "POST", "/emails/update", { ids: [id], ...body })).toEqual({ ids: [] });
	expect(await env.DB.prepare("SELECT folder, read, starred FROM emails").first()).toEqual({ folder: "inbox", read: 0, starred: 0 });
	for (const path of ["", "/thread", "/raw"]) expect((await call(4, "GET", `/emails/${id}${path}`)).status).toBe(404);
	expect((await call(4, "POST", "/drafts", { mode: "forward", original_id: id })).status).toBe(404);
	expect((await json(4, "GET", "/folders?domain=a.com")).unread).toEqual({});
});

it("deletes for good only from the trash, only for an admin, files too", async () => {
	const [a, b] = [await receive(), await receive({ Subject: "b" })];
	await json(2, "POST", "/emails/update", { ids: [a], folder: "trash" });
	expect((await call(2, "POST", "/emails/delete", { ids: [a] })).status).toBe(403);
	expect(await json(1, "POST", "/emails/delete", { ids: [a, b] })).toEqual({ deleted: 1 });
	expect(await env.MAIL.head("raw/1.eml")).toBeNull();
	expect(await env.MAIL.head("raw/2.eml")).not.toBeNull();
	await json(2, "POST", "/emails/update", { ids: [b], folder: "trash" });
	expect(await json(1, "POST", "/emails/delete", { all: true, domain: "b.com" })).toEqual({ deleted: 0 });
	expect(await json(1, "POST", "/emails/delete", { all: true })).toEqual({ deleted: 1 });
});

it("answers a mail: recipient, headers, quote, conversation, and the answer to the answer", async () => {
	const id = await receive({ References: "<m0@c.com>" }, { body: "<b>Hello</b><img src=cid:x>", type: "text/html" });
	const draft = await json(2, "POST", "/drafts", { mode: "reply", original_id: id });
	expect(draft).toMatchObject({ from_address: "sales@a.com", to_list: "buyer@c.com", cc_list: "", subject: "Re: Đơn hàng 1", html: "<p></p><p>Ann &amp; Co<br>Shop A</p>", quote: true });
	expect((await list(2))[0].has_draft).toBe(1);
	expect((await list(1))[0].has_draft).toBe(0);
	expect(await write(2, draft)).toBe(204);
	const answer = await (await send(2, draft)).json<any>();

	expect(sent).toHaveLength(1);
	expect(sent[0]).toMatchObject({ from: { email: "sales@a.com", name: "Shop A" }, to: ["buyer@c.com"], subject: "Re: Đơn hàng 1", headers: { "In-Reply-To": "<m1@c.com>", References: "<m0@c.com> <m1@c.com>" } });
	expect(sent[0].html).toMatch(/^<p>Hi<\/p><br><div>On .* UTC, Khach &lt;buyer@c.com&gt; wrote:<\/div><blockquote .*<b>Hello<\/b>\s*<\/blockquote>$/);
	expect(sent[0].text).toMatch(/^Hi\n\nOn .* wrote:\n> Hello$/);
	expect(sent[0].cc ?? sent[0].bcc ?? sent[0].attachments).toBeUndefined();

	expect(await ids(2, "?folder=sent")).toEqual([answer.id]);
	expect(await json(2, "GET", "/drafts")).toEqual([]);
	expect((await send(2, draft)).status).toBe(404);
	// The customer's mail program names an id we do not know: found by address and subject.
	const back = await receive({ Subject: "RE: Đơn hàng 1", "In-Reply-To": "<unknown@c.com>" });
	expect(await thread(2, id)).toEqual(expect.arrayContaining([id, answer.id, back]));
	expect((await list(2))[0]).toMatchObject({ id: back, thread_count: 3, people: expect.arrayContaining(["", "Khach"]) });
	// Our own mail answered again goes to the same person, from the same address.
	expect(await json(2, "POST", "/drafts", { mode: "reply", original_id: answer.id })).toMatchObject({ from_address: "sales@a.com", to_list: "buyer@c.com" });
	// Moved to the inbox it stays sent mail.
	await json(2, "POST", "/emails/update", { ids: [answer.id], folder: "archive" });
	await json(2, "POST", "/emails/update", { ids: [answer.id], folder: "inbox" });
	expect(await ids(2, "?folder=sent")).toEqual([answer.id]);
});

it("answers all without writing to itself, and to Reply-To", async () => {
	const id = await receive({ To: "Sales@a.com, Bob <bob@d.com>", Cc: "group: eve@d.com, bob@d.com;", "Reply-To": "desk@c.com" });
	expect(await json(2, "POST", "/drafts", { mode: "reply_all", original_id: id })).toMatchObject({ to_list: "desk@c.com, bob@d.com", cc_list: "eve@d.com" });
	expect(await json(2, "POST", "/drafts", { mode: "reply", original_id: id })).toMatchObject({ to_list: "desk@c.com", cc_list: "" });
});

it("forwards with copies of the files and as a conversation of its own", async () => {
	const id = await receive({ "Content-Type": 'multipart/mixed; boundary="b"' }, { type: "x", body: '--b\r\nContent-Type: text/html\r\n\r\n<img src="cid:pic">\r\n--b\r\nContent-Type: image/png; name="a.png"\r\nContent-ID: <pic>\r\nContent-Disposition: inline\r\n\r\nPNG\r\n--b\r\nContent-Type: text/plain; name="b.txt"\r\nContent-Disposition: attachment\r\n\r\nTXT\r\n--b--\r\n' });
	const draft = await json(2, "POST", "/drafts", { mode: "forward", original_id: id });
	expect(draft).toMatchObject({ to_list: "", subject: "Fwd: Đơn hàng 1" });
	expect(draft.attachments.map((f: any) => f.name)).toEqual(["a.png", "b.txt"]);
	await write(2, draft, { to_list: "new@d.com", bcc_list: "hidden@d.com" });
	const { id: forwarded } = await (await send(2, draft)).json<any>();
	expect(sent[0].headers).toBeUndefined();
	expect(sent[0].bcc).toEqual(["hidden@d.com"]);
	expect(sent[0].attachments.map((f: any) => [f.filename, f.disposition, f.contentId])).toEqual([["a.png", "inline", "pic"], ["b.txt", "attachment", undefined]]);
	expect(sent[0].html).toContain("Forwarded message");
	expect(await thread(2, forwarded)).toEqual([forwarded]);
	expect((await call(2, "GET", `/emails/${forwarded}/attachments/1`)).status).toBe(200);
});

it("new mail: files added and removed, sent once", async () => {
	expect((await json(2, "GET", "/drafts/senders")).map((s: any) => s.domain)).toEqual(["a.com"]);
	const draft = await json(2, "POST", "/drafts", { mode: "new" });
	expect(draft.from_address).toBe("info@a.com");
	const add = (name: string, bytes = 3) => call(2, "POST", `/drafts/${draft.id}/attachments?name=${encodeURIComponent(name)}`, new Uint8Array(bytes), { "Content-Type": "text/plain", Origin: "https://mail.test" });
	const [one] = await Promise.all([add("một.txt"), add("hai.txt")]).then((all) => Promise.all(all.map((r) => r.json<any>())));
	expect((await add("big", 18_000_000)).status).toBe(413);
	expect((await call(2, "DELETE", `/drafts/${draft.id}/attachments/${one.id}`)).status).toBe(204);
	expect((await json(2, "GET", `/drafts/${draft.id}`)).attachments.map((f: any) => f.name)).toEqual(["hai.txt"]);
	expect((await env.MAIL.list({ prefix: "att/draft/" })).objects).toHaveLength(1);
	await write(2, draft, { to_list: "Ann <ann@d.com>, bob@d.com", subject: "Chào\r\nBcc: x@x.com" });
	const answers = await Promise.all([send(2, draft), send(2, draft)]);
	expect(sent).toHaveLength(1);
	expect(answers.filter((r) => r.status === 200)).toHaveLength(1);
	expect(sent[0]).toMatchObject({ to: ["ann@d.com", "bob@d.com"], subject: "Chào Bcc: x@x.com" });
});

it("refuses to send what it must not", async () => {
	const id = await receive();
	for (const [method, path] of [["GET", "/drafts"], ["POST", "/drafts"], ["GET", "/drafts/senders"]] as const) expect((await call(3, method, path, method === "POST" ? { mode: "new" } : undefined)).status).toBe(403);
	const draft = await json(2, "POST", "/drafts", { mode: "new" });
	for (const [method, path] of [["GET", ""], ["PUT", ""], ["POST", "/send"], ["POST", "/attachments"]] as const) expect((await call(4, method, `/drafts/${draft.id}${path}`, method === "GET" ? undefined : { from_address: "", to_list: "", cc_list: "", bcc_list: "", subject: "", html: "", text: "" })).status, method + path).toBe(404);
	await call(4, "DELETE", `/drafts/${draft.id}`);
	const refused = async (change: object) => {
		expect(await write(2, draft, { to_list: "ann@d.com", ...change })).toBe(204);
		return (await (await send(2, draft)).json<any>()).error;
	};
	expect(await refused({ from_address: "x@b.com" })).toBe("domain"); // not theirs
	expect(await refused({ from_address: "x@off.com" })).toBe("domain"); // sending is off
	expect(await refused({ from_address: "@a.com" })).toBe("from");
	expect(await refused({ to_list: "" })).toBe("recipient");
	expect(await refused({ cc_list: "nope" })).toBe("address");
	expect(await refused({ to_list: Array.from({ length: 51 }, (_, i) => `u${i}@d.com`).join() })).toBe("recipients");
	const reply = await json(2, "POST", "/drafts", { mode: "reply", original_id: id });
	await env.DB.prepare("DELETE FROM user_domains WHERE user_id = 2").run();
	expect((await send(2, reply)).status).toBe(403);
	expect(sent).toEqual([]);
});

it("limits mails per hour", async () => {
	await env.DB.batch(Array.from({ length: 60 }, (_, i) => env.DB.prepare("INSERT INTO emails (raw_key, domain, to_address, size, received_at, sent_by, outgoing, folder) VALUES (?, 'a.com', 'x', 1, ?, 2, 1, 'sent')").bind(`s${i}`, new Date().toISOString())));
	const draft = await json(2, "POST", "/drafts", { mode: "new" });
	await write(2, draft, { to_list: "ann@d.com" });
	expect((await send(2, draft)).status).toBe(429);
});

it("a refused mail stays a draft; one with an unknown end is not offered again at once", async () => {
	const draft = await json(2, "POST", "/drafts", { mode: "new" });
	await write(2, draft, { to_list: "ann@d.com" });
	fail = Object.assign(new Error("suppressed"), { code: "E_RECIPIENT_SUPPRESSED" });
	expect(await (await send(2, draft)).json()).toMatchObject({ error: "E_RECIPIENT_SUPPRESSED" });
	fail = new Error("connection lost");
	expect(await (await send(2, draft)).json()).toMatchObject({ error: "unknown" });
	fail = null;
	expect(await (await send(2, draft)).json()).toMatchObject({ error: "sending" });
	expect(await write(2, draft)).toBe(404);
	await env.DB.prepare("UPDATE drafts SET sending_at = '2026-01-01T00:00:00.000Z'").run();
	expect((await send(2, draft)).status).toBe(200);
	expect(sent).toHaveLength(1);
});

it("old drafts, and those of a deleted user, go with their files", async () => {
	for (const user of [2, 4]) {
		const draft = await json(user, "POST", "/drafts", { mode: "new" });
		await call(user, "POST", `/drafts/${draft.id}/attachments?name=x`, new Uint8Array(3));
	}
	await call(1, "DELETE", "/users/4");
	expect((await env.MAIL.list({ prefix: "att/draft/" })).objects).toHaveLength(1);
	await prune(env, Date.now() + 31 * 86_400_000);
	expect((await env.MAIL.list({ prefix: "att/draft/" })).objects).toHaveLength(0);
	expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM drafts").first("n")).toBe(0);
});

it("keeps the headers short and the sender's settings checked", async () => {
	const long = threadHeaders({ message_id: "<last@x>", references_header: Array.from({ length: 200 }, (_, i) => `<id-number-${i}@example.com>`).join(" ") });
	expect(long.References!.length).toBeLessThanOrEqual(2000);
	expect(long.References).toMatch(/^<id-number-0@example.com> .* <last@x>$/);
	expect(threadHeaders({ message_id: null, references_header: null })).toEqual({});
	expect(quoted({ from_name: "<b>", from_address: "a@x.com", received_at: "2026-12-01T00:00:00Z", text_body: "<i>\nx", html_body: null } as EmailRecord, "reply").html).toContain("&lt;b&gt; &lt;a@x.com&gt; wrote:</div><blockquote");
	const put = (body: object, user = 1) => call(user, "PUT", "/admin/domains/a.com/sender", body);
	expect((await put({ name: "New", local: "Help", signature: "S" })).status).toBe(200);
	expect((await json(2, "GET", "/drafts/senders"))[0]).toEqual({ domain: "a.com", name: "New", local: "help", signature: "<p>S</p>" });
	for (const body of [{ name: "a\nb" }, { local: "a b" }, { signature: "x".repeat(2001) }]) expect((await put(body)).status).toBe(400);
	expect((await put({}, 2)).status).toBe(403);
});

it("tells customers, orders, payments, notices and advertising apart", () => {
	const kind = (from: string, subject: string, headers: Record<string, string> = {}, text = "", answersUs = false) =>
		classify({ from, subject, text, answersUs, headers: Object.entries(headers).map(([key, value]) => ({ key, value })) });
	const list = { "list-unsubscribe": "<https://x>" };
	expect(kind("ann@gmail.com", "Where is my order?")).toBe("person");
	expect(kind("ann@gmail.com", "Refund please", { "auto-submitted": "no" })).toBe("person");
	expect(kind("bob@agency.com", "Quick question", {}, "We offer SEO services and backlinks")).toBe("promo");
	expect(kind("bob@agency.com", "Re: your site", {}, "about the backlinks you asked for", true)).toBe("person");
	expect(kind("no-reply@amazon.com", "Order 123 has shipped")).toBe("order");
	expect(kind("noreply@shop.vn", "Đơn hàng của bạn đang giao")).toBe("order");
	expect(kind("service.noreply@bank.com", "Your payout is on its way")).toBe("finance");
	expect(kind("no-reply@x.com", "Your verification code for payment")).toBe("notice");
	expect(kind("hi@store.com", "20% off your next order", list)).toBe("promo");
	expect(kind("hi@store.com", "What we read this week", list)).toBe("promo");
	expect(kind("hi@store.com", "Invoice 42", list)).toBe("finance");
	expect(kind("mailer-daemon@x.com", "Undelivered mail")).toBe("notice");
	expect(kind("noreen@x.com", "Hello")).toBe("person");
	// What is easily taken for a customer.
	expect(kind("x1y2z3@marketplace.amazon.com", "Message from a customer: Where is my order")).toBe("person");
	expect(kind("convo-1@convos.etsy.com", "Please contact the customer - Delivered to Wrong Location")).toBe("person");
	expect(kind("no-reply@amazon.com", "Your message to a customer: Regarding order# 20000001")).toBe("order");
	expect(kind("no-reply@ebay.com", "2 new orders received", list)).toBe("order");
	expect(kind("no-reply@amazon.com", "Your item not received rate is not meeting the standard", list)).toBe("notice");
	expect(kind("payments@amazon.com", "Your money is on its way—plus, see your earnings & savings", list)).toBe("finance");
	expect(kind("support@ebay.com", "RE: We've received your case 10000001")).toBe("notice");
	expect(kind("sam@shop.tiktok.com", "Spots are filling fast", {}, "Hi\nUnsubscribe")).toBe("promo");
	expect(kind("contact@service30.orders-dhls.com", "Your parcel is held until Friday")).toBe("promo");
	expect(kind("bo@outlook.com", "Receipt", {}, "GEEK SQUAD AGENT INVOICE")).toBe("promo");
	expect(kind("ann@gmail.com", "Hello", {}, "Just following up on my order, still not here")).toBe("person");
	expect(kind("ann@gmail.com", "Re: Your order", {}, "Still broken\n> Unsubscribe")).toBe("person");
});

it("learns a corrected sender: old and new mail, and only where the user may teach", async () => {
	const from = { From: "news@c.com", Subject: "Hello" };
	const [a, b] = [await receive(from), await receive(from, { to: "x@b.com" })];
	const kinds = async () => Object.fromEntries((await env.DB.prepare("SELECT id, category FROM emails ORDER BY id").all<any>()).results.map((r) => [r.id, r.category]));
	expect(await kinds()).toEqual({ [a]: "notice", [b]: "notice" });
	expect(await json(4, "POST", "/emails/category", { ids: [a], category: "person" })).toEqual({ count: 0 }); // not theirs
	expect(await json(2, "POST", "/emails/category", { ids: [a], category: "order" })).toEqual({ count: 1 });
	const c = await receive(from);
	const d = await receive(from, { to: "x@b.com" });
	expect(await kinds()).toEqual({ [a]: "order", [b]: "notice", [c]: "order", [d]: "notice" });
	expect(await json(1, "POST", "/emails/category", { ids: [b], category: "promo" })).toEqual({ count: 4 });
	const e = await receive(from, { to: "x@b.com" });
	expect((await kinds())[e]).toBe("promo");
	expect((await call(1, "POST", "/emails/category", { ids: [a], category: "x" })).status).toBe(400);
	expect(await ids(1, "?category=promo&domain=b.com")).toEqual([e, d, b]);
	expect((await json(2, "GET", "/folders")).categories).toEqual({ promo: 2 });
});

it("empties a category of the inbox, only in the domains asked for and allowed, and can be undone", async () => {
	const ad = { From: "news@c.com", Subject: "20% off", "List-Unsubscribe": "<mailto:x@c.com>" };
	const [a, b, other] = [await receive(ad), await receive(ad, { to: "x@b.com" }), await receive()];
	await env.DB.prepare("INSERT INTO emails (raw_key, domain, to_address, received_at, size, folder, category, dash) VALUES ('d', 'a.com', 'x@a.com', '2026-12-01', 1, 'inbox', 'promo', 1)").run();
	const clear = (user: number, body: object) => json(user, "POST", "/emails/category/clear", { category: "promo", ...body });
	const folders = async () => (await env.DB.prepare("SELECT folder FROM emails ORDER BY id").all<any>()).results.map((r) => r.folder);
	expect([await clear(1, {}), await clear(1, { domain: "b.com" }), await clear(3, {})]).toEqual([{ count: 2 }, { count: 1 }, { count: 1 }]);
	expect(await clear(4, { domain: "a.com", to: "trash" })).toEqual({ ids: [] });
	expect(await clear(2, { to: "trash" })).toEqual({ ids: [a] });
	expect(await folders()).toEqual(["trash", "inbox", "inbox", "inbox"]);
	expect(await clear(1, { to: "archive" })).toEqual({ ids: [b] });
	expect(await clear(1, { to: "archive" })).toEqual({ ids: [] });
	expect(await folders()).toEqual(["trash", "archive", "inbox", "inbox"]);
	expect(await json(1, "POST", "/emails/update", { ids: [a, other], from: "trash", folder: "inbox" })).toEqual({ ids: [a] });
	for (const body of [{ to: "x" }, { category: "" }]) expect((await call(1, "POST", "/emails/category/clear", { category: "promo", ...body })).status).toBe(400);
});

it("categories can be added, renamed and removed; a mail can be taken out of all", async () => {
	const from = { From: "news@c.com", Subject: "20% off", "List-Unsubscribe": "<mailto:x@c.com>" };
	const a = await receive(from);
	const category = async (id: number) => env.DB.prepare("SELECT category FROM emails WHERE id = ?").bind(id).first("category");
	const kinds = async (dash = "") => (await json(1, "GET", `/folders${dash}`)).kinds.map((k: any) => k.name);
	expect(await category(a)).toBe("promo");
	const five = await kinds();
	expect(five).toEqual(["Khách hàng", "Đơn hàng", "Thanh toán", "Thông báo", "Quảng cáo"]);

	const own = await json(2, "POST", "/categories", { name: " Đối tác " });
	expect((await call(2, "POST", "/categories", { name: "Đối tác" })).status).toBe(409);
	expect((await call(2, "POST", "/categories", { name: " " })).status).toBe(400);
	expect(await kinds()).toEqual([...five, "Đối tác"]);
	expect(await kinds("?dash=1")).toEqual(five);
	expect((await call(1, "POST", "/rules?dash=1", { from_text: "x", category: own.key })).status).toBe(400);
	for (const method of ["PUT", "DELETE"]) expect((await call(2, method, `/categories/${own.key}`, { name: "y" })).status).toBe(403);
	expect((await call(1, "PUT", `/categories/${own.key}`, { name: "Thông báo" })).status).toBe(409);
	expect((await call(1, "PUT", `/categories/${own.key}`, { name: "Nhà cung cấp" })).status).toBe(204);

	// Remembered for the sender, shown to the admin, changed and forgotten there.
	expect(await json(1, "POST", "/emails/category", { ids: [a], category: own.key })).toEqual({ count: 1 });
	const b = await receive(from);
	expect([await category(b), (await json(1, "GET", "/folders")).categories]).toEqual([own.key, { [own.key]: 2 }]);
	const sender = { from_address: "news@c.com", domain: "", category: own.key };
	expect(await json(1, "GET", "/rules/senders")).toEqual([sender]);
	expect(await json(1, "GET", "/rules/senders?dash=1")).toEqual([]);
	expect((await call(2, "GET", "/rules/senders")).status).toBe(403);
	expect((await call(1, "PUT", "/rules/senders", { ...sender, category: "x" })).status).toBe(400);
	expect((await call(1, "PUT", "/rules/senders", { ...sender, category: "order" })).status).toBe(204);
	expect([await category(a), await category(await receive(from))]).toEqual(["order", "order"]);
	expect((await call(1, "DELETE", "/rules/senders", sender)).status).toBe(204);
	expect([await category(a), await category(await receive(from))]).toEqual(["order", "promo"]);

	// In no category: also the next mail.
	await json(1, "POST", "/emails/category", { ids: [a], category: "" });
	expect([await category(a), await category(await receive(from))]).toEqual([null, null]);
	await call(1, "DELETE", "/rules/senders", sender);

	// Removed: its mail stays, nothing names it any more.
	const { id } = await json(1, "POST", "/rules", { from_text: "z", star: true, category: own.key });
	await json(1, "POST", "/emails/category", { ids: [a], category: own.key });
	expect((await call(1, "DELETE", `/categories/${own.key}`)).status).toBe(204);
	expect([await kinds(), await category(a), (await ids(1)).includes(a), await json(1, "GET", "/rules/senders")]).toEqual([five, null, true, []]);
	expect((await json(1, "GET", "/rules")).find((r: any) => r.id === id).category).toBeNull();
	expect((await call(1, "POST", "/emails/category", { ids: [a], category: own.key })).status).toBe(400);

	// One of the five: no mail is sorted into it until its name is added again.
	await call(1, "DELETE", "/categories/promo");
	expect([await kinds(), await kinds("?dash=1"), await category(await receive(from))]).toEqual([five.slice(0, 4), five, null]);
	expect(await json(1, "POST", "/categories", { name: "Quảng cáo" })).toEqual({ key: "promo", name: "Quảng cáo" });
	expect([await kinds(), await category(await receive(from))]).toEqual([five, "promo"]);
});

it("labels whole conversations, and not those of others", async () => {
	const [a, b] = [await receive(), await receive({ "In-Reply-To": "<m1@c.com>" })];
	const other = await receive({ Subject: "z" }, { to: "x@b.com" });
	const label = await json(2, "POST", "/labels", { name: "Gấp", color: "#aa0000" });
	expect((await call(2, "POST", "/labels", { name: "Gấp", color: "#aa0000" })).status).toBe(409);
	for (const color of ["red", "#aa0000;x", ""]) expect((await call(2, "POST", "/labels", { name: "n", color })).status).toBe(400);
	expect((await call(2, "POST", "/emails/labels", { ids: [a, other], add: [label.id] })).status).toBe(204);
	expect(await ids(1, `?label=${label.id}`)).toEqual([b]);
	expect((await list(2))[0]).toMatchObject({ id: b, labels: [label.id] });
	expect((await json(2, "GET", `/emails/${a}/thread`)).labels).toEqual([label.id]);
	const unread = async (user: number, query = "") => (await json(user, "GET", `/folders${query}`)).labels[0].unread;
	expect([await unread(2), await unread(4), await unread(2, "?domain=b.com")]).toEqual([2, 0, 0]);
	await json(2, "POST", "/emails/update", { ids: [a], read: true });
	expect(await unread(2)).toBe(1);
	expect(await ids(4, `?label=${label.id}`)).toEqual([]);
	await call(4, "POST", "/emails/labels", { ids: [a], remove: [label.id] });
	expect(await ids(2, `?label=${label.id}`)).toEqual([b]);
	await json(2, "POST", "/emails/update", { ids: [b], folder: "archive" }); // still listed, once
	expect(await ids(2, `?label=${label.id}`)).toEqual([b]);
	await call(2, "POST", "/emails/labels", { ids: [b], remove: [label.id] });
	expect(await ids(2, `?label=${label.id}`)).toEqual([]);
	await call(2, "POST", "/emails/labels", { ids: [b], add: [label.id] });
	expect((await call(2, "DELETE", `/labels/${label.id}`)).status).toBe(403);
	expect((await call(1, "DELETE", `/labels/${label.id}`)).status).toBe(204);
	expect((await list(2, "?folder=archive"))[0].labels).toEqual([]);
});

it("filters conversations: unread, starred, with files, not answered", async () => {
	const [a, b] = [await receive(), await receive({ "In-Reply-To": "<m1@c.com>" })];
	const answered = await receive({ Subject: "q" });
	const draft = await json(2, "POST", "/drafts", { mode: "reply", original_id: answered });
	await write(2, draft);
	await send(2, draft);
	await json(2, "POST", "/emails/update", { ids: [b, answered], read: true });
	await json(2, "POST", "/emails/update", { ids: [a], starred: true });
	expect(await ids(2, "?filter=unread")).toEqual([b]); // its first mail is unread
	expect(await ids(2, "?filter=starred")).toEqual([b]);
	expect(await ids(2, "?filter=files")).toEqual([]);
	expect(await ids(2, "?filter=unanswered")).toEqual([b]);
	expect(await ids(2, "?filter=unread,unanswered&category=person")).toEqual([b]);
	expect(await ids(2, "?filter=unread&q=don")).toEqual([a]);
	const again = await receive({ Subject: "Re: q" });
	await env.DB.prepare("UPDATE emails SET received_at = ? WHERE id = ?").bind(new Date(Date.now() + 1000).toISOString(), again).run();
	expect(await ids(2, "?filter=unanswered")).toEqual([again, b]);
});

it("rules sort new mail, and old mail on request; what they name may be deleted", async () => {
	const old = await receive({ Subject: "USPS shipped" });
	const label = await json(1, "POST", "/labels", { name: "L", color: "#112233" });
	const rule = { from_text: "nobody, KHACH", to_text: "sales@a.com", subject_text: "usps", folder: "archive", label_id: label.id, category: "order", star: true, mark_read: true };
	expect((await call(2, "POST", "/rules", rule)).status).toBe(403);
	for (const bad of [{}, { star: true }, { from_text: " , " , star: true }, { from_text: "x" }, { ...rule, folder: "1" }, { ...rule, folder: "sent" }, { ...rule, label_id: 99 }, { ...rule, category: "x" }, { ...rule, words: "a,".repeat(51) }]) expect((await call(1, "POST", "/rules", bad)).status, JSON.stringify(bad)).toBe(400);
	const { id } = await json(1, "POST", "/rules", rule);
	const fits = await receive({ Subject: "Re: USPS shipped", From: "Khách <x@d.com>" });
	const misses = [await receive({ Subject: "USPS shipped", From: "Khách <x@d.com>" }, { to: "sales@b.com" }), await receive({ Subject: "else" })];
	expect((await list(1, `?label=${label.id}`))[0]).toMatchObject({ id: fits, category: "order", starred: 1, read: 1, labels: [label.id] });
	expect((await ids(1)).sort()).toEqual([old, ...misses].sort());

	expect(await json(1, "POST", `/rules/${id}/run`)).toEqual({ count: 1 });
	expect((await ids(1, `?label=${label.id}`)).sort()).toEqual([old, fits].sort());
	await call(1, "DELETE", `/labels/${label.id}`);
	expect((await json(1, "GET", "/rules"))[0]).toMatchObject({ folder: "archive", label_id: null, star: 1 });
	await env.DB.prepare("UPDATE rules SET folder = NULL").run();
	const next = await receive({ Subject: "USPS again" });
	expect((await list(1)).find((e) => e.id === next)).toMatchObject({ starred: 1, folder: "inbox" });
	// A mail delivered twice by the queue is not sorted again.
	await json(1, "POST", "/emails/update", { ids: [next], starred: false });
	const key = await env.DB.prepare("SELECT raw_key FROM emails WHERE id = ?").bind(next).first<string>("raw_key");
	await store({ rawKey: key!, to: "sales@a.com", from: "x@c.com", size: 1, receivedAt: new Date().toISOString() }, env);
	expect((await list(1)).find((e) => e.id === next)!.starred).toBe(0);
	await call(1, "PUT", `/rules/${id}`, { ...rule, folder: null, label_id: null, enabled: false });
	expect((await list(1)).find((e) => e.id === next)).toBeTruthy();
	const off = await receive({ Subject: "USPS off" });
	expect((await list(1)).find((e) => e.id === off)!.starred).toBe(0);
});

it("rules join words with a comma, a plus and quotes; a preview shows what they fit", async () => {
	const act = await receive({ Subject: "INFORM Consumers Act" });
	const loose = await receive({ Subject: "Information: action needed" });
	const law = await receive({ Subject: "The law, part 2 [new]" });
	const fits = async (rule: object) => (await json(1, "POST", "/rules/preview", rule)).emails.map((e: any) => e.id);
	expect(await fits({ subject_text: "inform + act" })).toEqual([loose, act]);
	expect(await fits({ subject_text: '"inform" + "act"' })).toEqual([act]);
	expect(await fits({ subject_text: "“Inform” + “Act”, law" })).toEqual([law, act]);
	expect(await fits({ subject_text: '"law, part 2"' })).toEqual([law]);
	expect(await fits({ subject_text: '"[new]"' })).toEqual([law]);
	expect(await fits({ subject_text: '"RE: [new]"' })).toEqual([law]);
	expect(await fits({ subject_text: "re:" })).toEqual([]);
	expect(await fits({ subject_text: '"la*"' })).toEqual([]);
	expect(await fits({ subject_text: '"an exact phrase that is longer than a pattern may be"' })).toEqual([]);
	expect(await fits({ subject_text: "law", from_text: "else@c.com" })).toEqual([]);
	expect((await json(1, "POST", "/rules/preview", { words: "chao" })).count).toBe(3);
	expect(await fits({ subject_text: "law, act, -information" })).toEqual([law, act]);
	expect(await fits({ subject_text: 'law, act + -"action"' })).toEqual([law, act]);
	expect(await fits({ subject_text: '-"law" + act' })).toEqual([loose, act]);
	expect(await fits({ from_text: "c.com", subject_text: '-law, -"act"' })).toEqual([loose]);
	expect(await fits({ subject_text: 'law, "-x"' })).toEqual([law]);
	expect((await call(1, "POST", "/rules/preview", { words: "-chao", from_text: "-x" })).status).toBe(400);
	expect(await fits({ has_file: true })).toEqual([]);
	await env.DB.prepare("UPDATE emails SET attachments = '[{}]' WHERE id IN (?, ?)").bind(act, law).run();
	expect(await fits({ has_file: true })).toEqual([law, act]);
	expect(await fits({ has_file: true, subject_text: "-law" })).toEqual([act]);
	expect((await call(1, "POST", "/rules/preview", { words: ' "" , + ' })).status).toBe(400);
	expect((await call(2, "POST", "/rules/preview", { words: "x" })).status).toBe(403);
	const many = { words: Array.from({ length: 50 }, (_, i) => `"w${i}"`).join(" + "), star: true, folder: "archive" };
	expect((await call(1, "POST", "/rules", many)).status).toBe(201);
	expect(await receive()).toBeGreaterThan(law);
});

it("moves what fits to the trash once, without a rule", async () => {
	const [a, other, b] = [await receive({ Subject: "Order #1 sent" }), await receive({ Subject: "Hello" }), await receive({ Subject: "Order #2 sent" })];
	const like = { from_text: "buyer@c.com", subject_text: "Order + sent" };
	expect((await call(2, "POST", "/rules/trash", like)).status).toBe(403);
	expect((await call(1, "POST", "/rules/trash", {})).status).toBe(400);
	expect(await json(1, "POST", "/rules/trash?dash=1", like)).toEqual({ ids: [] });
	expect((await json(1, "POST", "/rules/trash", like)).ids.toSorted()).toEqual([a, b].toSorted());
	expect(await ids(1)).toEqual([other]);
	expect(await json(1, "GET", "/rules")).toEqual([]);
	const next = await receive({ Subject: "Order #3 sent" });
	expect(await ids(1)).toEqual([next, other]);
});

it("several rules on the inbox end as they would for new mail", async () => {
	const label = await json(1, "POST", "/labels", { name: "L", color: "#112233" });
	const rules = [
		await json(1, "POST", "/rules", { from_text: "c.com", folder: "archive", star: true }),
		await json(1, "POST", "/rules", { from_text: "buyer", folder: "trash", label_id: label.id }),
	];
	await env.DB.prepare("UPDATE rules SET enabled = 0").run();
	const old = await receive();
	await env.DB.prepare("UPDATE rules SET enabled = 1").run();
	const fresh = await receive({ Subject: "other" });
	for (const { id } of rules) expect(await json(1, "POST", `/rules/${id}/run?part=sort`)).toEqual({ count: 1 });
	expect([await json(1, "POST", `/rules/${rules[1].id}/run?part=move`), await json(1, "POST", `/rules/${rules[0].id}/run?part=move`)]).toEqual([{ count: 1 }, { count: 0 }]);
	const state = async (id: number) => env.DB.prepare("SELECT folder, starred, (SELECT COUNT(*) FROM thread_labels WHERE thread_id = emails.thread_id) AS labels FROM emails WHERE id = ?").bind(id).first();
	expect(await state(old)).toEqual({ folder: "trash", starred: 1, labels: 1 });
	expect(await state(fresh)).toEqual(await state(old));
});

it("a label opens its conversations of every domain, to read", async () => {
	const { id: label } = await json(1, "POST", "/labels", { name: "Team", color: "#112233" });
	const { id: other } = await json(1, "POST", "/labels", { name: "Other", color: "#112233" });
	const own = await receive({ Subject: "One" });
	const shared = await receive({ Subject: "Two" }, { to: "x@b.com" });
	const answered = await receive({ Subject: "Re: Two", References: "<m2@c.com>" }, { to: "x@b.com" });
	const hidden = await receive({ Subject: "Three" }, { to: "x@b.com" });
	await call(1, "POST", "/emails/labels", { ids: [hidden], add: [other] });
	const user = { email: "u2@x.com", name: "x", role: "domains", domains: ["a.com"], canSend: true };
	const share = (labels: unknown) => call(1, "PUT", "/users/2", { ...user, labels });
	expect(await ids(2)).toEqual([own]);

	expect((await share([label, 999])).status).toBe(204);
	expect((await share("x")).status).toBe(400);
	expect((await json(1, "GET", "/users")).find((u: any) => u.id === 2).labels).toEqual([label]);
	expect(await ids(2)).toEqual([own]);
	await call(1, "POST", "/emails/labels", { ids: [shared], add: [label] });
	expect(await ids(2)).toEqual([answered, own]);
	expect(await ids(2, `?label=${label}`)).toEqual([answered]);
	expect(await ids(2, "?q=two")).toEqual([answered, shared]);
	expect(await thread(2, answered)).toEqual([shared, answered]);
	expect((await json(2, "GET", "/domains")).map((d: any) => [d.domain, d.total])).toEqual([["a.com", 1], ["b.com", 2]]);
	expect((await json(2, "GET", "/folders")).unread.inbox).toBe(3);
	for (const path of ["", "/raw", "/thread"]) expect([(await call(2, "GET", `/emails/${shared}${path}`)).status, (await call(2, "GET", `/emails/${hidden}${path}`)).status], path).toEqual([200, 404]);
	expect(await ids(3)).toEqual([own]); // nobody else

	// Sending stays with the domains.
	expect((await json(2, "GET", "/drafts/senders")).map((s: any) => s.domain)).toEqual(["a.com"]);
	const draft = await json(2, "POST", "/drafts", { mode: "reply", original_id: shared });
	expect((await send(2, draft)).status).toBeGreaterThanOrEqual(400);
	expect(sent).toEqual([]);

	// A category they correct changes that mail, and teaches nothing about a domain that is not theirs.
	expect(await json(2, "POST", "/emails/category", { ids: [shared, hidden], category: "promo" })).toEqual({ count: 1 });
	expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM sender_categories").first("n")).toBe(0);

	// To another label: the first one was why they saw it.
	expect((await call(2, "POST", "/emails/labels", { ids: [shared], add: [other], remove: [label] })).status).toBe(204);
	expect((await env.DB.prepare("SELECT label_id FROM thread_labels JOIN emails USING (thread_id) WHERE id = ?").bind(shared).all<any>()).results.map((r) => r.label_id)).toEqual([other]);
	expect((await call(2, "GET", `/emails/${shared}`)).status).toBe(404);
	await call(1, "DELETE", `/labels/${label}`);
	expect((await json(1, "GET", "/users")).find((u: any) => u.id === 2).labels).toEqual([]);
});

it("every domain, but only the chosen labels", async () => {
	const { id: label } = await json(1, "POST", "/labels", { name: "Team", color: "#112233" });
	const [a, b, other] = [await receive({ Subject: "One" }), await receive({ Subject: "Two" }, { to: "x@b.com" }), await receive({ Subject: "Three" })];
	await call(1, "POST", "/emails/labels", { ids: [a, b], add: [label] });
	const save = (labels: number[], role = "labels") => call(1, "PUT", "/users/2", { email: "u2@x.com", name: "x", role, domains: ["a.com"], labels, canSend: true });
	expect((await save([label])).status).toBe(204);
	expect((await json(1, "GET", "/users")).find((u: any) => u.id === 2)).toMatchObject({ role: "labels", labels: [label] });
	expect((await json(2, "GET", "/me")).role).toBe("labels");
	expect(await ids(2)).toEqual([b, a]);
	expect(await ids(2, "?q=three")).toEqual([]);
	expect((await call(2, "GET", `/emails/${other}`)).status).toBe(404);
	expect((await json(2, "GET", "/folders")).unread.inbox).toBe(2);
	expect((await call(2, "GET", "/users")).status).toBe(403);

	// They work for every domain: an answer goes out from any.
	expect((await json(2, "GET", "/drafts/senders")).map((s: any) => s.domain)).toEqual(["a.com", "b.com"]);
	expect((await call(2, "POST", "/drafts", { mode: "reply", original_id: other })).status).toBe(404);
	const draft = await json(2, "POST", "/drafts", { mode: "reply", original_id: b });
	await write(2, draft);
	expect((await send(2, draft)).ok).toBe(true);
	// A mail they do not see is neither changed nor learned from.
	expect(await json(2, "POST", "/emails/category", { ids: [a, other], category: "promo" })).toEqual({ count: 1 });
	expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM sender_categories").first("n")).toBe(0);

	// Without a label, also when the last one is deleted: nothing, not everything.
	await call(1, "DELETE", `/labels/${label}`);
	expect(await ids(2)).toEqual([]);
	expect(await json(2, "GET", "/domains")).toEqual([]);
	await save([], "all");
	expect(await ids(2, "?q=three")).toEqual([other]);
});

it("reads the filters copied from Gmail", () => {
	const one = (matches: string, todo = 'Apply label "L"') => readGmail(`Matches: ${matches}\nDo this: ${todo}`)[0]!;
	expect(readGmail('\tMatches: from:(no-reply@market.example OR safety@market.example) INFORM Act\nDo this: Apply label "INFORM Act"\tedit\tdelete\nMatches: from:(a.com)\nDo this: Skip Inbox, Mark as read, Star it, Never send it to Spam')).toMatchObject([
		{ from_text: "no-reply@market.example, safety@market.example", words: '"INFORM Act"', label: "INFORM Act", folder: null, star: false, mark_read: false, problem: null, left: [] },
		{ from_text: "a.com", words: "", label: null, folder: "archive", star: true, mark_read: true, problem: null, left: ["Never send it to Spam"] },
	]);
	expect(one("a b OR c").words).toBe('"a b", "c"');
	expect(one("from:(support@market.example OR care@market.example) (Your dispute case OR We’ve received your dispute case OR RE: We've received your case)", 'Skip Inbox, Apply label "Dispute"')).toMatchObject({
		from_text: "support@market.example, care@market.example", words: `"Your dispute case", "We've received your dispute case", "RE: We've received your case"`, label: "Dispute", folder: "archive", problem: null,
	});
	expect(one("subject:(Shop support case verification code) from:help@market.example").subject_text).toBe('"Shop support case verification code"');
	expect(one('a b c OR d e f "g h" i subject:j k AND l').words).toBe('"a b c" + "g h" + "i" + "k" + "l", "d e f" + "g h" + "i" + "k" + "l"');
	expect(one('subject:("hoàn tiền" | refund) to:x@y.com {p q}')).toMatchObject({ subject_text: '"hoàn tiền", "refund"', to_text: "x@y.com", words: '"p", "q"' });
	expect(one("{from:a.com from:b.com}").from_text).toBe("a.com, b.com");
	expect(one("from:(*@market.example)").from_text).toBe("@market.example");
	expect(one("from:(market.example -news@market.example) -subject:(a OR \"b c\") -no-reply has:attachment x - y")).toMatchObject({ from_text: "market.example, -news@market.example", subject_text: '-"a", -"b c"', words: '"x" + "y", -"no-reply"', has_file: true, problem: null });
	expect(one("has:attachment")).toMatchObject({ has_file: true, words: "", problem: null });
	for (const bad of ["-x", "from:a -(b c)", "from:a -has:attachment", "a OR -b", "has:attachment OR from:x", "from:a has:drive", "x older_than:2d", "from:a.com OR subject:x", "{from:a.com to:b.com}", "", "a )"]) expect(one(bad).problem, bad).toBeTruthy();
	expect(one("from:a.com", "Forward to x@y.com")).toMatchObject({ problem: expect.any(String), left: ["Forward to x@y.com"] });
	expect(readGmail("hello")).toEqual([]);
});

it("lists the senders of a section by domain for a rule", async () => {
	for (const From of ["a@mail.shop.com", "b@shop.com", "b@shop.com", "x@groups.co.uk"]) await receive({ From });
	const senders = await json(1, "GET", "/rules/from");
	expect(senders).toEqual([{ address: "b@shop.com", count: 2 }, { address: "a@mail.shop.com", count: 1 }, { address: "x@groups.co.uk", count: 1 }]);
	expect(await json(1, "GET", "/rules/from?dash=1")).toEqual([]);
	expect((await call(2, "GET", "/rules/from")).status).toBe(403);
	expect(await json(1, "GET", "/rules/to")).toEqual([{ address: "sales@a.com", count: 4 }]);
	expect((await json(1, "POST", "/rules/preview", { to_text: tag("a.com") })).count).toBe(4);
	expect(suggest(senders, "shop").map((s) => [s.text, s.count])).toEqual([["shop.com", 3], ["b@shop.com", 2], ["a@mail.shop.com", 1]]);
	expect(["ups.com", "-ups.com", "a@b.com", "Geek Squad"].map(tag)).toEqual(['"ups.com"', '-"ups.com"', "a@b.com", "Geek Squad"]);
	expect(tagsOf('"a, b", c + d, ,-e')).toEqual(['"a, b"', "c + d", "-e"]);
	expect([' Your case ', '"act"', '"act', '-"a b"'].map(wordTag)).toEqual(["Your case", '"act"', "act", '-"a b"']);
	expect(["“law", "“law, part 2”", '"a"', ""].map(openQuote)).toEqual([true, false, false, false]); // “ ” = what an iPhone types
	expect(["Re: Order #12-3 has shipped", "Case 9, “urgent” - reply + act", "Re: 123", "Đơn hàng"].map(subjectLike)).toEqual(["Order + has shipped", "Case + urgent + reply + act", "", "Đơn hàng"]);
	const rule = async (from_text: string) => (await json(1, "POST", "/rules/preview", { from_text })).count;
	expect([await rule(tag("shop.com")), await rule(tag("oups.co.uk")), await rule("oups.co.uk")]).toEqual([3, 0, 1]);
	expect(["a@x.io", "a@b.c.com.vn", "a@t.co"].map(baseDomain)).toEqual(["x.io", "c.com.vn", "t.co"]);
});

it("filters by several domains, never past what the user may read", async () => {
	const [a, b, c] = [await receive(), await receive({}, { to: "x@b.com" }), await receive({}, { to: "x@off.com" })];
	expect(await ids(1, "?domain=a.com,B.com")).toEqual([b, a]);
	expect(await ids(1, "?domain=a.com,b.com&q=chao")).toEqual([b, a]);
	expect(await ids(4, "?domain=a.com,b.com")).toEqual([b]);
	expect((await json(1, "GET", "/folders?domain=a.com,b.com")).unread).toEqual({ inbox: 2 });
	expect((await json(4, "GET", "/folders?domain=a.com,b.com")).unread).toEqual({ inbox: 1 });

	await json(1, "POST", "/emails/update", { ids: [a, b, c], folder: "trash" });
	expect(await json(1, "POST", "/emails/delete", { all: true, domain: "," })).toEqual({ deleted: 0 });
	expect(await json(1, "POST", "/emails/delete", { all: true, domain: "a.com,b.com" })).toEqual({ deleted: 2 });
	expect(await ids(1, "?folder=trash")).toEqual([c]);
});

it("folders became labels: their mail is labelled and archived, their rules do the same", async () => {
	const [filed, answer, reply, untouched] = [await receive({ Subject: "a" }), await receive({ Subject: "b" }), await receive({ Subject: "c" }), await receive({ Subject: "d" })];
	const vip = await json(1, "POST", "/labels", { name: "VIP", color: "#112233" });
	await env.DB.batch([
		env.DB.prepare("INSERT INTO folders (id, name, dash) VALUES (1, 'PO', 0), (2, 'vip', 0), (3, 'PO', 1)"),
		env.DB.prepare("UPDATE emails SET folder = '1' WHERE id IN (?, ?)").bind(filed, answer),
		env.DB.prepare("UPDATE emails SET outgoing = 1 WHERE id = ?").bind(answer),
		env.DB.prepare("UPDATE emails SET folder = '2' WHERE id = ?").bind(reply),
		env.DB.prepare("INSERT INTO rules (from_text, folder, label_id, star, dash) VALUES ('one', '1', NULL, 1, 0), ('two', '1', ?1, 1, 0), ('three', '2', ?1, 0, 0), ('four', 'trash', NULL, 0, 0), ('five', '3', NULL, 0, 1)").bind(vip.id),
	]);
	for (const query of (env as any).TEST_MIGRATIONS.find((m: any) => m.name.startsWith("0010"))!.queries) await env.DB.prepare(query).run();
	const labels: any[] = (await json(1, "GET", "/folders")).labels;
	expect(labels.map((l) => l.name)).toEqual(["PO", "VIP"]);
	const po = labels[0].id;
	const dashPo = (await json(1, "GET", "/folders?dash=1")).labels[0].id;
	const at = async (id: number) => env.DB.prepare("SELECT folder, (SELECT group_concat(label_id) FROM thread_labels WHERE thread_id = emails.thread_id) AS labels FROM emails WHERE id = ?").bind(id).first();
	expect([await at(filed), await at(answer), await at(reply), await at(untouched)]).toEqual([
		{ folder: "archive", labels: String(po) }, { folder: "sent", labels: String(po) }, { folder: "archive", labels: String(vip.id) }, { folder: "inbox", labels: null },
	]);
	expect((await env.DB.prepare("SELECT from_text, folder, label_id, star, dash FROM rules ORDER BY id").raw()).map(String)).toEqual([
		["one", "archive", po, 1, 0], ["two", "archive", vip.id, 1, 0], ["three", "archive", vip.id, 0, 0], ["four", "trash", null, 0, 0], ["five", "archive", dashPo, 0, 1], ["two", "archive", po, 0, 0],
	].map(String));
	expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM folders").first("n")).toBe(0);
});
