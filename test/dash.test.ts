import { applyD1Migrations, createExecutionContext, createMessageBatch, type D1Migration, getQueueResult, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { createSession } from "../src/auth";
import { receives, workerRule } from "../src/cloudflare";
import { type DashEvent, dashJob, recipient } from "../src/dash";
import type { Job } from "../src/inbound";
import worker from "../src/index";

// 1 admin, 2 reads b.com only
beforeEach(async () => {
	await reset();
	await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS);
	await env.DB.batch([
		env.DB.prepare("INSERT INTO users (id, email, name, role, password_hash, must_change, can_send, created_at) VALUES (1, 'u1@x.com', 'x', 'admin', 'x', 0, 0, ''), (2, 'u2@x.com', 'x', 'domains', 'x', 0, 1, '')"),
		env.DB.prepare("INSERT INTO user_domains (user_id, domain) VALUES (2, 'b.com')"),
		env.DB.prepare("INSERT INTO domains (domain, zone_id, sending) VALUES ('shop.com', 'z', 'on')"),
	]);
});

const eml = (to: string, headers = "") =>
	[`Received: from mx.market.example (1.2.3.4)`, `        by cloudflare-email.net (cloudflare) id abc`, `        for <${to}>; Tue, 22 Dec 2026 00:00:00 +0000`, "Received: from evil by evil.com for <victim@b.com>; x", "From: Market <noreply@market.example>", "To: Someone <list@market.example>", `Subject: Order 1`, ...(headers ? [headers] : []), "Content-Type: text/plain", "", "for <body@b.com>"].join("\r\n");
const event = (key: string, read?: boolean): DashEvent => ({ object: { key }, read });

async function consume(bodies: (Job | DashEvent)[], queue = "mailhive") {
	const batch = createMessageBatch<Job | DashEvent>(queue, bodies.map((body, i) => ({ id: String(i), timestamp: new Date(), attempts: 1, body })));
	await worker.queue(batch, env);
	return getQueueResult(batch, createExecutionContext());
}
async function call(user: number, method: string, path: string, body?: unknown, testEnv: Env = env) {
	const request = new Request(`https://mail.test/api${path}`, { method, headers: { Cookie: `__Host-session=${await createSession(env, user)}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
	return worker.fetch(request as Parameters<typeof worker.fetch>[0], testEnv, createExecutionContext());
}
const json = async (...args: Parameters<typeof call>) => (await call(...args)).json<any>();

it("the recipient is the one Cloudflare wrote, then To", () => {
	const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
	expect(recipient(bytes(eml("Sales@Shop.com")))).toBe("sales@shop.com");
	expect(recipient(bytes("Received: from a by evil.com for <x@y.com>\r\nTo: A <me@shop.com>\r\n\r\nhi"))).toBe("me@shop.com");
	expect(recipient(bytes("Subject: x\r\n\r\nTo: a@b.com"))).toBe("unknown@unknown");
});

it("a new mail of the Dash is copied once, in a section of its own; the Dash's file stays", async () => {
	await env.DASH_MAIL!.put("raw/1.eml", eml("sales@shop.com"));
	expect((await consume([event("raw/1.eml")])).explicitAcks).toEqual(["0"]);
	await consume([event("raw/1.eml")]);
	await consume([event("raw/deleted-on-the-dash.eml")]);
	expect((await env.DB.prepare("SELECT domain, to_address, dash, read FROM emails").all()).results).toEqual([{ domain: "shop.com", to_address: "sales@shop.com", dash: 1, read: 0 }]);

	expect((await json(1, "GET", "/emails")).emails).toEqual([]);
	const { emails } = await json(1, "GET", "/emails?dash=1");
	expect(emails).toHaveLength(1);
	expect((await json(1, "GET", "/emails?dash=1&q=order")).emails).toHaveLength(1);
	expect((await json(1, "GET", "/emails?q=order")).emails).toEqual([]);
	expect(await json(1, "GET", "/domains")).toEqual([{ domain: "shop.com", dash: 1, total: 1, unread: 1 }]);
	expect((await json(1, "GET", "/folders")).unread).toEqual({});
	expect((await json(1, "GET", "/folders?dash=1")).unread).toEqual({ inbox: 1 });
	// Rights are those of the domain.
	expect((await json(2, "GET", "/emails?dash=1")).emails).toEqual([]);
	expect((await call(2, "GET", `/emails/${emails[0].id}`)).status).toBe(404);

	// Emptying our trash leaves the Dash's; deleting for good here leaves the Dash's own file.
	await call(1, "POST", "/emails/update", { ids: [emails[0].id], folder: "trash" });
	expect(await json(1, "POST", "/emails/delete", { all: true })).toEqual({ deleted: 0 });
	expect(await json(1, "POST", "/emails/delete", { all: true, dash: true })).toEqual({ deleted: 1 });
	expect(await env.MAIL.get("raw/1.eml")).toBeNull();
	expect(await env.DASH_MAIL!.head("raw/1.eml")).not.toBeNull();
});

it("a domain that moved from the Dash to us: conversations are not mixed", async () => {
	await env.DASH_MAIL!.put("raw/1.eml", eml("sales@shop.com", "Message-ID: <one@market.example>"));
	await env.MAIL.put("raw/2.eml", eml("sales@shop.com", "In-Reply-To: <one@market.example>"));
	await consume([event("raw/1.eml")]);
	await consume([{ rawKey: "raw/2.eml", to: "sales@shop.com", from: "a@b.c", size: 1, receivedAt: new Date().toISOString() }]);
	expect((await json(1, "GET", "/emails")).emails).toHaveLength(1);
	expect((await json(1, "GET", "/emails?dash=1")).emails).toHaveLength(1);
});

it("an answer to a mail of the Dash, and the answer to that, stay in its section", async () => {
	await env.DASH_MAIL!.put("raw/1.eml", eml("sales@shop.com"));
	await consume([event("raw/1.eml")]);
	const testEnv = { ...env, EMAIL: { send: async () => ({ messageId: "x@cloudflare.net" }) } } as unknown as Env;
	const id = (await json(1, "GET", "/emails?dash=1")).emails[0].id;
	for (const input of [{ mode: "reply", original_id: id }, { mode: "new", domain: "shop.com" }]) {
		const draft = await json(1, "POST", "/drafts", input, testEnv);
		const saved = await call(1, "PUT", `/drafts/${draft.id}`, { ...draft, from_address: "sales@shop.com", to_list: "noreply@market.example", subject: draft.subject || "Hello", html: "<p>x</p>", text: "x" }, testEnv);
		expect(saved.status).toBeLessThan(300);
		expect((await call(1, "POST", `/drafts/${draft.id}/send`, {}, testEnv)).status).toBe(200);
	}
	expect((await json(1, "GET", "/emails?dash=1&folder=sent")).emails).toHaveLength(2);
	expect((await json(1, "GET", "/emails?folder=sent")).emails).toEqual([]);
	await env.DASH_MAIL!.put("raw/2.eml", eml("sales@shop.com").replace("Order 1", "Re: Hello"));
	await consume([event("raw/2.eml")]);
	expect((await env.DB.prepare("SELECT COUNT(DISTINCT thread_id) AS n FROM emails").first("n"))).toBe(2);
});

it("import: queues only what is missing, as read; admins only", async () => {
	for (const n of [1, 2, 3]) await env.DASH_MAIL!.put(`raw/${n}.eml`, eml(`a${n}@shop.com`));
	await env.DASH_MAIL!.put("att/1/0-file", "x");
	await consume([event("raw/1.eml")]);
	const queued: DashEvent[] = [];
	const testEnv = { ...env, QUEUE: { sendBatch: async (list: { body: DashEvent }[]) => void queued.push(...list.map((m) => m.body)) } } as unknown as Env;
	expect((await call(2, "POST", "/dash/import", {}, testEnv)).status).toBe(403);
	expect(await json(1, "POST", "/dash/import", {}, testEnv)).toEqual({ queued: 2, cursor: null });
	expect(queued.map((e) => e.object.key)).toEqual(["raw/2.eml", "raw/3.eml"]);
	await consume(queued);
	expect((await json(1, "GET", "/domains"))).toEqual([{ domain: "shop.com", dash: 1, total: 3, unread: 1 }]);
	expect(await json(1, "POST", "/dash/import", {}, testEnv)).toEqual({ queued: 0, cursor: null });
});

it("labels, rules and learned senders of the two sections are independent", async () => {
	await env.DASH_MAIL!.put("raw/1.eml", eml("sales@shop.com"));
	await env.MAIL.put("raw/2.eml", eml("sales@shop.com"));
	const ours = (rawKey: string): Job => ({ rawKey, to: "sales@shop.com", from: "a@b.c", size: 1, receivedAt: new Date().toISOString() });
	await consume([event("raw/1.eml"), ours("raw/2.eml")]);
	const one = async (dash: string) => (await json(1, "GET", `/emails?${dash}`)).emails[0];
	const [theirs, our] = [await one("dash=1"), await one("")];

	// The same names in both.
	const made: Record<string, any> = {};
	for (const dash of ["", "?dash=1"]) {
		made[dash] = { label: await json(1, "POST", `/labels${dash}`, { name: "L", color: "#112233" }) };
		expect((await call(1, "POST", `/labels${dash}`, { name: "l", color: "#112233" })).status).toBe(409);
	}
	for (const dash of ["", "?dash=1"]) {
		const menu = await json(1, "GET", `/folders${dash}`);
		expect(menu.labels).toEqual([{ ...made[dash].label, unread: 0 }]);
	}

	// Mail does not get under a label of the other section.
	const { label } = made["?dash=1"];
	await call(1, "POST", "/emails/labels", { ids: [theirs.id, our.id], add: [label.id] });
	expect((await one("dash=1")).labels).toEqual([label.id]);
	expect((await one("")).labels).toEqual([]);

	// A corrected sender.
	const other = our.category === "promo" ? "order" : "promo";
	expect(await json(1, "POST", "/emails/category", { ids: [theirs.id], category: other })).toEqual({ count: 1 });
	expect((await one("")).category).toBe(our.category);

	// Rules: what they name must be of the section; they sort only its mail.
	const rule = { from_text: "market", label_id: label.id, folder: "archive", star: true };
	expect((await call(1, "POST", "/rules", rule)).status).toBe(400);
	const { id } = await json(1, "POST", "/rules?dash=1", rule);
	expect(await json(1, "GET", "/rules")).toEqual([]);
	expect(await json(1, "GET", "/rules?dash=1")).toHaveLength(1);
	expect((await call(1, "PUT", `/rules/${id}`, { ...rule, words: "order" })).status).toBe(204);
	expect(await json(1, "POST", `/rules/${id}/run`)).toEqual({ count: 1 });
	await env.DASH_MAIL!.put("raw/3.eml", eml("sales@shop.com"));
	await env.MAIL.put("raw/4.eml", eml("sales@shop.com"));
	await consume([event("raw/3.eml"), ours("raw/4.eml")]);
	expect((await env.DB.prepare("SELECT raw_key, folder, category FROM emails WHERE raw_key IN ('raw/3.eml', 'raw/4.eml') ORDER BY raw_key").all()).results)
		.toEqual([{ raw_key: "raw/3.eml", folder: "archive", category: other }, { raw_key: "raw/4.eml", folder: "inbox", category: our.category }]);
});

it("without a second section there is nothing to import, and its queued mail is dropped", async () => {
	const without = { ...env, DASH_MAIL: undefined, SECTION_WORKER: "" } as Env;
	expect((await call(1, "POST", "/dash/import", {}, without)).status).toBe(404);
	expect(await dashJob(event("raw/1.eml"), without)).toBeNull();
	const rule = workerRule("");
	expect(receives(without, rule).receives).toBe("worker");
	expect(receives(env, workerRule(env.SECTION_WORKER)).receives).toBe("dash");
});
