import { applyD1Migrations, createExecutionContext, createMessageBatch, type D1Migration, getQueueResult, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import type { Job, StoredAttachment } from "../src/inbound";
import worker from "../src/index";
import { prune } from "../src/prune";

const EML = [
	"From: =?UTF-8?B?S2jDoWNoIEjDoG5n?= <Buyer@Example.com>",
	"To: Sales <sales@shop-a.com>",
	"Subject: =?UTF-8?B?xJDGoW4gaMOgbmcgMTIz?=",
	"Message-ID: <m1@example.com>",
	"In-Reply-To: <m0@shop-a.com>",
	"References: <m0@shop-a.com>",
	"MIME-Version: 1.0",
	'Content-Type: multipart/mixed; boundary="b"',
	"",
	"--b",
	"Content-Type: text/plain; charset=utf-8",
	"",
	"Xin chào",
	"--b",
	"Content-Type: text/html; charset=utf-8",
	"",
	"<p>Xin chào</p>",
	"--b",
	'Content-Type: text/plain; name="a.txt"',
	'Content-Disposition: attachment; filename="a.txt"',
	"Content-Transfer-Encoding: base64",
	"",
	btoa("file content"),
	"--b--",
	"",
].join("\r\n");

beforeEach(async () => {
	await reset();
	await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS);
});

function incoming(to = "Sales@Shop-A.com", eml = EML) {
	const bytes = new TextEncoder().encode(eml);
	return { to, from: "bounce@example.com", raw: new Response(bytes).body!, rawSize: bytes.length, forward: vi.fn(), setReject: vi.fn() };
}

/** Runs email() with a captured queue; returns the queued jobs. */
async function receive(message: ReturnType<typeof incoming>, overrides: object = {}): Promise<Job[]> {
	const jobs: Job[] = [];
	const testEnv = { ...env, QUEUE: { send: async (job: Job) => void jobs.push(job) }, ...overrides } as unknown as Env;
	await worker.email(message as unknown as ForwardableEmailMessage, testEnv);
	return jobs;
}

async function consume(jobs: Job[], queue = "mailhive", testEnv: Env = env) {
	const batch = createMessageBatch<Job>(queue, jobs.map((body, i) => ({ id: String(i), timestamp: new Date(), attempts: 1, body })));
	await worker.queue(batch, testEnv);
	return getQueueResult(batch, createExecutionContext());
}

const rows = async () => (await env.DB.prepare("SELECT * FROM emails ORDER BY id").all<Record<string, any>>()).results;

it("stores a mail with its headers, bodies and attachment", async () => {
	const jobs = await receive(incoming());
	expect((await consume(jobs)).explicitAcks).toEqual(["0"]);

	const [row] = await rows();
	expect(row).toMatchObject({
		domain: "shop-a.com",
		to_address: "sales@shop-a.com",
		from_address: "buyer@example.com",
		from_name: "Khách Hàng",
		subject: "Đơn hàng 123",
		message_id: "<m1@example.com>",
		in_reply_to: "<m0@shop-a.com>",
		references_header: "<m0@shop-a.com>",
	});
	expect(row!.text_body).toContain("Xin chào");
	expect(row!.html_body).toContain("<p>Xin chào</p>");

	const [file] = JSON.parse(row!.attachments) as StoredAttachment[];
	expect(file).toMatchObject({ name: "a.txt", type: "text/plain", size: 12 });
	expect(await (await env.MAIL.get(file!.key))!.text()).toBe("file content");
	expect(await (await env.MAIL.get(row!.raw_key))!.text()).toBe(EML);
});

it("stores a job delivered twice only once", async () => {
	const jobs = await receive(incoming());
	await consume(jobs);
	await consume(jobs);
	expect(await rows()).toHaveLength(1);
});

it("cuts a body that would not fit in a D1 row", async () => {
	const eml = `Subject: big\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${"ệ".repeat(1_000_000)}`;
	expect((await consume(await receive(incoming(undefined, eml)))).explicitAcks).toEqual(["0"]);
	const html = (await rows())[0]!.html_body as string;
	expect(new TextEncoder().encode(html).length).toBeLessThanOrEqual(1_200_000);
	expect(html).toMatch(/^ệ+$/);
});

it("retries a failed job without blocking the others", async () => {
	const [good] = await receive(incoming());
	const result = await consume([{ ...good!, rawKey: "raw/missing.eml" }, good!]);
	expect(result.retryMessages.map((m) => m.msgId)).toEqual(["0"]);
	expect(result.explicitAcks).toEqual(["1"]);
	expect(await rows()).toHaveLength(1);
});

it("forwards only to the address of the recipient's domain", async () => {
	await env.DB.prepare("INSERT INTO domains (domain, forward_to) VALUES ('shop-a.com', 'main@example.net')").run();
	const a = incoming();
	const b = incoming("sales@shop-b.com");
	await receive(a);
	await receive(b);
	expect(a.forward).toHaveBeenCalledExactlyOnceWith("main@example.net");
	// Not known yet: the default address. Known, with forwarding left empty: nowhere.
	expect(b.forward).toHaveBeenCalledExactlyOnceWith(env.DEFAULT_FORWARD);
	await env.DB.prepare("INSERT INTO domains (domain, receives) VALUES ('shop-b.com', 'mailhive')").run();
	const c = incoming("sales@shop-b.com");
	await receive(c);
	expect(c.forward).not.toHaveBeenCalled();
});

it("keeps the mail when the forward fails", async () => {
	await env.DB.prepare("INSERT INTO domains (domain, forward_to) VALUES ('shop-a.com', 'main@example.net')").run();
	const message = incoming();
	message.forward.mockRejectedValue(new Error("not verified"));
	expect(await receive(message)).toHaveLength(1);
});

it("a mail that cannot be stored or queued is still forwarded; if that fails too, the sender retries", async () => {
	const down = async () => {
		throw new Error("down");
	};
	for (const broken of [{ MAIL: { put: down } }, { QUEUE: { send: down } }]) {
		await env.DB.prepare("INSERT INTO domains (domain, receives) VALUES ('shop-a.com', 'mailhive')").run();
		await expect(receive(incoming(), broken)).rejects.toThrow("down"); // nowhere to forward to
		await env.DB.prepare("UPDATE domains SET forward_to = 'main@example.net'").run();
		const saved = incoming();
		await receive(saved, broken);
		expect(saved.forward).toHaveBeenCalledExactlyOnceWith("main@example.net");
		const lost = incoming();
		lost.forward.mockRejectedValue(new Error("not verified"));
		await expect(receive(lost, broken)).rejects.toThrow("down");
		expect(lost.setReject).not.toHaveBeenCalled();
		await env.DB.prepare("DELETE FROM domains").run();
	}
});

it("dead letters: stored if it works now, else listed as failed", async () => {
	const [good] = await receive(incoming());
	const result = await consume([good!, { ...good!, rawKey: "raw/missing.eml" }], "mailhive-dlq");
	expect(result.explicitAcks).toEqual(["0", "1"]);
	expect(await rows()).toMatchObject([
		{ failed: 0, subject: "Đơn hàng 123" },
		{ failed: 1, subject: null, domain: "shop-a.com", from_address: "bounce@example.com", raw_key: "raw/missing.eml" },
	]);
});

it("dead letters: kept for later while D1 is down", async () => {
	const [job] = await receive(incoming());
	const down = { ...env, DB: { prepare: () => { throw new Error("D1 down"); } } } as unknown as Env;
	const item = { body: job!, ack: vi.fn(), retry: vi.fn() };
	await worker.queue({ queue: "mailhive-dlq", messages: [item] } as unknown as MessageBatch<Job>, down);
	expect(item.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 3600 });
	expect(item.ack).not.toHaveBeenCalled();
});

it("prunes mail older than 30 days with its files, keeps the rest", async () => {
	const day = 86_400_000;
	const now = Date.now();
	const at = (days: number) => new Date(now - days * day).toISOString();
	const jobs = [...(await receive(incoming())), ...(await receive(incoming()))];
	await consume([{ ...jobs[0]!, receivedAt: at(31) }, { ...jobs[1]!, receivedAt: at(29) }]);
	// More than one batch of old mail.
	await env.DB.batch(Array.from({ length: 150 }, (_, i) =>
		env.DB.prepare("INSERT INTO emails (raw_key, domain, to_address, size, received_at) VALUES (?, 'x.com', 'a@x.com', 1, ?)").bind(`raw/old-${i}`, at(40))));

	expect(await prune(env, now)).toBe(151);
	expect((await rows()).map((row) => row.raw_key)).toEqual([jobs[1]!.rawKey]);
	const left = (await env.MAIL.list()).objects.map((object) => object.key);
	expect(left.sort()).toEqual([jobs[1]!.rawKey.replace("raw/", "att/").replace(".eml", "/0"), jobs[1]!.rawKey].sort());
});

it("never prunes with a bad RETENTION_DAYS", async () => {
	await expect(prune({ ...env, RETENTION_DAYS: 0 } as unknown as Env)).rejects.toThrow("RETENTION_DAYS");
});
