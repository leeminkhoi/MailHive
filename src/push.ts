import { Hono } from "hono";
import { type AppEnv, sessionHash } from "./auth";

/** Web Push: RFC 8030 (sending), 8291 (encryption), 8292 (VAPID). */
const DAY = 86_400;
const TIMEOUT_MS = 10_000;
const MAX_TEXT = 200; // a push holds 4 KB
/** The push services of the browsers. The address comes from the user: nothing else is ever called. */
const SERVICES = /^https:\/\/(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)\//;

interface Target {
	endpoint: string;
	p256dh: string;
	auth: string;
}
export interface Notice {
	title: string;
	body: string;
	url: string;
}

const utf8 = (text: string) => new TextEncoder().encode(text);
const encode = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes as Uint8Array).toString("base64url");
const decode = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));
const P256 = { name: "ECDH", namedCurve: "P-256" };

async function signingKey(env: Env): Promise<{ public: string; private_jwk: string }> {
	const read = () => env.DB.prepare("SELECT public, private_jwk FROM push_key").first<{ public: string; private_jwk: string }>();
	const found = await read();
	if (found) return found;
	const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
	await env.DB.prepare("INSERT OR IGNORE INTO push_key (id, public, private_jwk) VALUES (1, ?, ?)")
		.bind(encode((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer), JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)))
		.run();
	return (await read())!;
}

/** Only the browser that subscribed can read it. */
export async function encrypt(target: Pick<Target, "p256dh" | "auth">, text: string): Promise<Uint8Array<ArrayBuffer>> {
	const theirs = decode(target.p256dh);
	const pair = (await crypto.subtle.generateKey(P256, true, ["deriveBits"])) as CryptoKeyPair;
	const ours = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
	const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, P256, false, []) } as unknown as SubtleCryptoDeriveKeyAlgorithm, pair.privateKey, 256);
	const hkdf = async (salt: Uint8Array, key: ArrayBuffer, info: Uint8Array, bytes: number) =>
		crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", key, "HKDF", false, ["deriveBits"]), bytes * 8);
	const secret = await hkdf(decode(target.auth), shared, Buffer.concat([utf8("WebPush: info\0"), theirs, ours]), 32);
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const key = await crypto.subtle.importKey("raw", await hkdf(salt, secret, utf8("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
	const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: await hkdf(salt, secret, utf8("Content-Encoding: nonce\0"), 12) }, key, Buffer.concat([utf8(text), new Uint8Array([2])]));
	const size = new Uint8Array(4);
	new DataView(size.buffer).setUint32(0, 4096);
	return new Uint8Array(Buffer.concat([salt, size, new Uint8Array([ours.length]), ours, new Uint8Array(sealed)]));
}

/** Answers how many push services took it. A subscription its browser has ended is forgotten. */
async function send(env: Env, targets: Target[], notice: Notice): Promise<number> {
	if (!targets.length) return 0;
	const { public: publicKey, private_jwk } = await signingKey(env);
	const key = await crypto.subtle.importKey("jwk", JSON.parse(private_jwk), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
	const sent = await Promise.all(targets.map(async (target) => {
		try {
			const claims = { aud: new URL(target.endpoint).origin, exp: Math.floor(Date.now() / 1000) + DAY / 2, sub: env.APP_URL };
			const unsigned = `${encode(utf8('{"typ":"JWT","alg":"ES256"}'))}.${encode(utf8(JSON.stringify(claims)))}`;
			const signature = encode(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(unsigned)));
			const { status, ok } = await fetch(target.endpoint, {
				method: "POST",
				headers: { Authorization: `vapid t=${unsigned}.${signature}, k=${publicKey}`, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(DAY), Urgency: "high" },
				body: await encrypt(target, JSON.stringify(notice)),
				redirect: "manual",
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			if (status === 404 || status === 410) await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(target.endpoint).run();
			else if (!ok) console.error("push refused", new URL(target.endpoint).host, status);
			return ok;
		} catch (error) {
			console.error("push failed", error);
			return false;
		}
	}));
	return sent.filter(Boolean).length;
}

/** Tells those who may read it about a mail that has just been stored, when it is unread in the inbox. Never throws: the mail is safe. */
export async function announce(env: Env, rawKey: string): Promise<void> {
	try {
		const mail = await env.DB.prepare("SELECT id, domain, thread_id, dash, category, from_name, from_address, to_address, subject FROM emails WHERE raw_key = ? AND folder = 'inbox' AND read = 0 AND outgoing = 0")
			.bind(rawKey)
			.first<{ id: number; domain: string; thread_id: string | null; dash: number; category: string | null; from_name: string | null; from_address: string | null; to_address: string; subject: string | null }>();
		if (!mail) return;
		const { results } = await env.DB.prepare(
			`SELECT endpoint, p256dh, auth FROM push_subscriptions JOIN sessions USING (token_hash) JOIN users ON users.id = user_id
			WHERE expires_at > ? AND disabled = 0 AND must_change = 0 AND (push_subscriptions.dash IS NULL OR push_subscriptions.dash = ?) AND (category IS NULL OR category = ?)
				AND ((role <> 'domains' AND labels_only = 0) OR (role = 'domains' AND EXISTS (SELECT 1 FROM user_domains WHERE user_domains.user_id = users.id AND domain = ?))
					OR EXISTS (SELECT 1 FROM user_labels JOIN thread_labels USING (label_id) WHERE user_labels.user_id = users.id AND thread_id = ?))`,
		)
			.bind(new Date().toISOString(), mail.dash, mail.category, mail.domain, mail.thread_id)
			.all<Target>();
		await send(env, results, {
			title: (mail.from_name || mail.from_address || mail.to_address).slice(0, MAX_TEXT),
			body: [mail.subject?.slice(0, MAX_TEXT), mail.to_address.slice(0, MAX_TEXT)].filter(Boolean).join("\n"),
			url: `/${mail.dash ? "dash" : "mail"}/inbox/${mail.id}`,
		});
	} catch (error) {
		console.error("not announced", rawKey, error);
	}
}

export const push = new Hono<AppEnv>();

push.get("/key", async (c) => c.json({ key: (await signingKey(c.env)).public }));

/** This browser: {endpoint, keys: {p256dh, auth}, dash: 0 | 1 | null, category: string | null}. Again to change what it is told. */
push.post("/", async (c) => {
	const body = await c.req.json<any>().catch(() => null);
	const { endpoint, keys, dash = null, category = null } = body ?? {};
	const valid = typeof endpoint === "string" && endpoint.length < 2000 && SERVICES.test(endpoint)
		&& typeof keys?.p256dh === "string" && decode(keys.p256dh).length === 65 && typeof keys.auth === "string" && decode(keys.auth).length === 16
		&& [0, 1, null].includes(dash) && (category === null || (typeof category === "string" && category.length < 50));
	if (!valid) return c.json({ error: "Not a push subscription" }, 400);
	await c.env.DB.prepare("INSERT OR REPLACE INTO push_subscriptions (endpoint, token_hash, p256dh, auth, dash, category) VALUES (?, ?, ?, ?, ?, ?)").bind(endpoint, await sessionHash(c), keys.p256dh, keys.auth, dash, category).run();
	return c.body(null, 204);
});

/** All of this session: a session is one browser. */
push.delete("/", async (c) => {
	await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE token_hash = ?").bind(await sessionHash(c)).run();
	return c.body(null, 204);
});

/** {title, body}: shows it in this browser. */
push.post("/test", async (c) => {
	const body = await c.req.json<{ title?: unknown; body?: unknown }>().catch(() => null);
	const { results } = await c.env.DB.prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE token_hash = ?").bind(await sessionHash(c)).all<Target>();
	const sent = await send(c.env, results, { title: String(body?.title ?? "").slice(0, MAX_TEXT), body: String(body?.body ?? "").slice(0, MAX_TEXT), url: "/settings" });
	return sent ? c.body(null, 204) : c.json({ error: "Not sent" }, 502);
});
