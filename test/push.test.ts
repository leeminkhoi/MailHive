import { applyD1Migrations, createExecutionContext, type D1Migration, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSession } from "../src/auth";
import { store } from "../src/inbound";
import worker from "../src/index";
import { hashPassword } from "../src/password";

const PASSWORD = "correct horse battery";
const HASH = await hashPassword(PASSWORD);
const calls: { url: string; init: RequestInit }[] = [];
let status = 201;

beforeEach(async () => {
	await reset();
	await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS);
	await env.DB.batch(["admin", "all", "domains"].map((role) => env.DB.prepare("INSERT INTO users (email, name, role, password_hash, must_change, created_at) VALUES (?, ?, ?, ?, 0, '')").bind(`${role}@x.com`, role, role, HASH)));
	await env.DB.prepare("INSERT INTO user_domains VALUES (3, 'a.com')").run();
	calls.length = 0;
	status = 201;
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response(null, { status })));
});
afterEach(() => vi.unstubAllGlobals());

const call = async (token: string, method: string, path: string, body?: unknown) =>
	worker.fetch(new Request(`https://mail.test/api${path}`, { method, headers: { Cookie: `__Host-session=${token}`, "Content-Type": "application/json", Origin: "https://mail.test" }, body: body === undefined ? undefined : JSON.stringify(body) }) as Parameters<typeof worker.fetch>[0], env, createExecutionContext());
const b64 = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes as Uint8Array).toString("base64url");

/** A browser: its session, what it sends us, and how it reads a push (the other half of RFC 8291). */
async function browser(user: number, name: string, want: object = {}) {
	const token = await createSession(env, user);
	const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
	const own = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
	const auth = crypto.getRandomValues(new Uint8Array(16));
	const endpoint = `https://fcm.googleapis.com/fcm/send/${name}`;
	const body = { endpoint, keys: { p256dh: b64(own), auth: b64(auth) }, ...want };
	expect((await call(token, "POST", "/push", body)).status).toBe(204);
	const hkdf = async (salt: Uint8Array, key: ArrayBuffer, info: Uint8Array, bytes: number) => crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", key, "HKDF", false, ["deriveBits"]), bytes * 8);
	async function read(sent: Uint8Array) {
		const [salt, theirs, sealed] = [sent.slice(0, 16), sent.slice(21, 86), sent.slice(86)];
		expect(sent[20]).toBe(65);
		const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, { name: "ECDH", namedCurve: "P-256" }, false, []) } as any, pair.privateKey, 256);
		const secret = await hkdf(auth, shared, Buffer.concat([Buffer.from("WebPush: info\0"), own, theirs]), 32);
		const key = await crypto.subtle.importKey("raw", await hkdf(salt, secret, Buffer.from("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
		const plain = Buffer.from(await crypto.subtle.decrypt({ name: "AES-GCM", iv: await hkdf(salt, secret, Buffer.from("Content-Encoding: nonce\0"), 12) }, key, sealed));
		expect(plain.at(-1)).toBe(2);
		return JSON.parse(plain.subarray(0, -1).toString());
	}
	return { token, endpoint, body, read };
}

let mails = 0;
async function receive(to: string, extra: object = {}) {
	const rawKey = `raw/${++mails}.eml`;
	await env.MAIL.put(rawKey, `From: "Khách" <buyer@c.com>\r\nTo: ${to}\r\nSubject: Hello ${mails}\r\nMessage-ID: <p${mails}@c.com>\r\n\r\nWhere is my order?`);
	await store({ rawKey, to, from: "buyer@c.com", size: 1, receivedAt: new Date().toISOString(), ...extra }, env);
	const told = calls.splice(0);
	return { told: told.map((c) => c.url.split("/").at(-1)).sort(), bodies: told.map((c) => c.init.body as Uint8Array), headers: told.map((c) => c.init.headers as Record<string, string>) };
}

it("tells a browser about new mail, encrypted and signed", async () => {
	const boss = await browser(1, "boss");
	const { told, bodies, headers } = await receive("sales@a.com");
	expect(told).toEqual(["boss"]);
	const id = await env.DB.prepare("SELECT id FROM emails").first("id");
	expect(await boss.read(bodies[0]!)).toEqual({ title: "Khách", body: `Hello ${mails}\nsales@a.com`, url: `/mail/inbox/${id}` });

	const [, jwt = "", key = ""] = /^vapid t=(\S+), k=(\S+)$/.exec(headers[0]!.Authorization!)!;
	expect(await (await call(boss.token, "GET", "/push/key")).json()).toEqual({ key });
	const [head, claims = "", signature = ""] = jwt.split(".");
	const verify = await crypto.subtle.importKey("raw", Buffer.from(key, "base64url"), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
	expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verify, Buffer.from(signature, "base64url"), Buffer.from(`${head}.${claims}`))).toBe(true);
	expect(JSON.parse(Buffer.from(claims, "base64url").toString()).aud).toBe("https://fcm.googleapis.com");
});

it("tells only who may read the mail and asked for it", async () => {
	const boss = await browser(1, "boss");
	await browser(2, "ours", { dash: 0 });
	await browser(2, "dash", { dash: 1 });
	await browser(2, "orders", { category: "order" });
	await browser(3, "limited");
	expect((await receive("x@a.com")).told).toEqual(["boss", "limited", "ours"]);
	expect((await receive("x@b.com")).told).toEqual(["boss", "ours"]);
	expect((await receive("x@a.com", { dash: true })).told).toEqual(["boss", "dash", "limited"]);
	expect((await receive("x@a.com", { read: true })).told).toEqual([]); // old mail that is imported

	// By a label a rule gives it, whatever the domain.
	await env.DB.prepare("INSERT INTO labels (id, name, color) VALUES (7, 'L', '#112233')").run();
	await env.DB.prepare("INSERT INTO user_labels (user_id, label_id) VALUES (3, 7)").run();
	await env.DB.prepare("INSERT INTO rules (from_text, label_id) VALUES ('buyer', 7)").run();
	expect((await receive("x@b.com")).told).toEqual(["boss", "limited", "ours"]);
	await env.DB.prepare("UPDATE users SET role = 'all', labels_only = 1 WHERE id = 3").run();
	expect((await receive("x@b.com")).told).toEqual(["boss", "limited", "ours"]);
	await env.DB.prepare("DELETE FROM rules").run();
	expect((await receive("x@a.com")).told).toEqual(["boss", "ours"]);
	await env.DB.prepare("UPDATE users SET role = 'domains', labels_only = 0 WHERE id = 3").run();

	await env.DB.prepare("INSERT INTO rules (from_text, folder) VALUES ('buyer', 'archive')").run();
	expect((await receive("x@a.com")).told).toEqual([]);
	await env.DB.prepare("DELETE FROM rules").run();
	await env.DB.prepare("UPDATE users SET disabled = 1 WHERE id = 3").run();
	await call(boss.token, "POST", "/logout", {});
	expect((await receive("x@a.com")).told).toEqual(["ours"]);
});

it("keeps the mail when a push fails, and forgets browsers that are gone", async () => {
	const boss = await browser(1, "boss");
	const count = () => env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first("n");
	status = 500;
	await receive("x@a.com");
	expect(await count()).toBe(1);
	expect((await call(boss.token, "POST", "/push/test", { title: "t", body: "b" })).status).toBe(502);
	status = 410;
	await receive("x@a.com");
	expect([await count(), await env.DB.prepare("SELECT COUNT(*) AS n FROM emails").first("n")]).toEqual([0, 2]);

	status = 201;
	calls.length = 0;
	await call(boss.token, "POST", "/push", boss.body);
	expect((await call(boss.token, "POST", "/push/test", { title: "t", body: "b" })).status).toBe(204);
	expect(await boss.read(calls[0]!.init.body as Uint8Array)).toEqual({ title: "t", body: "b", url: "/settings" });
	for (const endpoint of ["https://evil.example/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://fcm.googleapis.com@evil.example/x", 1]) expect((await call(boss.token, "POST", "/push", { ...boss.body, endpoint })).status).toBe(400);
	expect((await call(boss.token, "POST", "/push", { ...boss.body, keys: { p256dh: "x", auth: "y" } })).status).toBe(400);
	expect((await call(boss.token, "DELETE", "/push")).status).toBe(204);
	expect(await count()).toBe(0);
	expect((await call("none", "GET", "/push/key")).status).toBe(401);
});

it("lets people change their own name and login email", async () => {
	const token = await createSession(env, 3);
	const put = (body: object) => call(token, "PUT", "/me", body);
	expect(await (await put({ name: " Lan ", email: "domains@x.com" })).json()).toEqual({ email: "domains@x.com", name: "Lan", role: "domains", mustChange: false, canSend: false });
	expect((await put({ name: "Lan", email: "lan@x.com" })).status).toBe(403);
	expect((await put({ name: "Lan", email: "lan@x.com", password: "wrong" })).status).toBe(403);
	expect((await put({ name: "Lan", email: "admin@x.com", password: PASSWORD })).status).toBe(409);
	for (const bad of [{ name: "", email: "domains@x.com" }, { name: "Lan", email: "lan" }, {}]) expect((await put(bad)).status).toBe(400);
	expect((await put({ name: "Lan", email: "Lan@X.com", password: PASSWORD, role: "admin" })).status).toBe(200);
	expect(await env.DB.prepare("SELECT email, name, role FROM users WHERE id = 3").first()).toEqual({ email: "lan@x.com", name: "Lan", role: "domains" });
	expect((await call(token, "GET", "/me")).status).toBe(200);
});
