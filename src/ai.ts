import { Hono } from "hono";
import { type AppEnv, requireAdmin } from "./auth";

const TIMEOUT_MS = 60_000;

/** An outside AI that speaks OpenAI's chat/completions, as most do. */
interface Outside {
	url: string;
	model: string;
	key: string;
}
interface Row {
	url: string;
	model: string;
	key_sealed: string;
	key_end: string;
}

/** The outside AI gave no answer. The message may quote it: for an admin only. */
export class OutsideError extends Error {}

const stored = (env: Env) => env.DB.prepare("SELECT url, model, key_sealed, key_end FROM ai").first<Row>();

/** A copy of the database alone does not open the key. After a change of the token it has to be entered again. */
const lock = async (env: Env) =>
	crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ai key:${env.CLOUDFLARE_API_TOKEN}`)), "AES-GCM", false, ["encrypt", "decrypt"]);

async function seal(env: Env, key: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await lock(env), new TextEncoder().encode(key));
	return iv.toHex() + new Uint8Array(sealed).toHex();
}

async function open(env: Env, sealed: string): Promise<string> {
	const bytes = Uint8Array.fromHex(sealed);
	try {
		return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, await lock(env), bytes.slice(12)));
	} catch {
		throw new OutsideError("The stored key cannot be read since CLOUDFLARE_API_TOKEN changed. Enter it again.");
	}
}

/** The one set by an admin; null = Workers AI. */
export async function outsideAi(env: Env): Promise<Outside | null> {
	const row = await stored(env);
	return row && { url: row.url, model: row.model, key: await open(env, row.key_sealed) };
}

export async function ask({ url, model, key }: Outside, system: string, text: string): Promise<string> {
	// No temperature or max_tokens: newer models refuse them.
	const post = (extra: object) =>
		fetch(`${url}/chat/completions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
			body: JSON.stringify({ model, messages: [{ role: "system", content: system }, { role: "user", content: text }], ...extra }),
			redirect: "manual", // the key goes nowhere else
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	let status = 0;
	let body = "";
	try {
		let response = await post({ reasoning_effort: "low" }); // faster and cheaper
		if (response.status === 400) response = await post({}); // a model that does not think refuses it
		status = response.status;
		body = await response.text();
	} catch (error) {
		throw new OutsideError(error instanceof Error && error.name === "TimeoutError" ? `No answer within ${TIMEOUT_MS / 1000} seconds` : "The address cannot be reached");
	}
	let answer: { choices?: { finish_reason?: string; message?: { content?: string | null } }[] } | null = null;
	try {
		answer = JSON.parse(body);
	} catch {} // an error page
	const choice = status === 200 ? answer?.choices?.[0] : undefined;
	const said = choice?.message?.content?.trim();
	if (!said || choice?.finish_reason === "length" || choice?.finish_reason === "content_filter") {
		const why = /"message":\s*"((?:[^"\\]|\\.)*)"/.exec(status === 200 ? "" : body)?.[1]?.replaceAll('\\"', '"') ?? body;
		throw new OutsideError(`HTTP ${status}${choice?.finish_reason ? ` (${choice.finish_reason})` : ""}: ${why.replaceAll(key, "…").slice(0, 300)}`);
	}
	return said;
}

/** Admin: which AI translates. The key goes in and never comes out. */
export const ai = new Hono<AppEnv>();
ai.use(requireAdmin);

ai.get("/", async (c) => {
	const row = await stored(c.env);
	return c.json(row && { url: row.url, model: row.model, key_end: row.key_end });
});

/** {url, model, key}: tried first, kept only if it translates. No key = the one stored, for the same address only. */
ai.put("/", async (c) => {
	const body = await c.req.json<Record<string, unknown>>().catch(() => null);
	const field = (name: string) => (typeof body?.[name] === "string" ? body[name].trim() : "");
	const url = field("url").replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
	const model = field("model");
	const parsed = URL.parse(url);
	if (parsed?.protocol !== "https:" || parsed.username || parsed.search || parsed.hash || url.length > 300 || !model || model.length > 200) return c.json({ error: "url: https, model: 1 to 200 characters" }, 400);
	let key = field("key");
	const sample = "Hello, how are you today?";
	try {
		if (!key && (await stored(c.env))?.url === url) key = (await outsideAi(c.env))!.key;
		if (!/^[\x21-\x7e]{8,500}$/.test(key)) return c.json({ error: "key: missing or not a key" }, 400);
		const said = await ask({ url, model, key }, "Translate the user message into Vietnamese. Answer with the translation alone.", sample);
		await c.env.DB.prepare("INSERT OR REPLACE INTO ai (id, url, model, key_sealed, key_end) VALUES (1, ?, ?, ?, ?)").bind(url, model, await seal(c.env, key), key.slice(-4)).run();
		return c.json({ url, model, key_end: key.slice(-4), said: said.slice(0, 200) });
	} catch (error) {
		if (!(error instanceof OutsideError)) throw error;
		return c.json({ error: "The AI did not answer", detail: error.message }, 502);
	}
});

/** Back to Workers AI; the key is gone. */
ai.delete("/", async (c) => {
	await c.env.DB.prepare("DELETE FROM ai").run();
	return c.body(null, 204);
});
