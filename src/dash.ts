import { Hono } from "hono";
import { type AppEnv, requireAdmin } from "./auth";
import type { Job } from "./inbound";

/**
 * The second section, "the Dash" in this code: the mail of another Worker, shown beside ours. Optional: SECTION_NAME,
 * SECTION_WORKER and the bucket DASH_MAIL of wrangler.jsonc.
 * Queued by R2 for every mail the Dash's own Worker keeps in its bucket (event notification on raw/), and by the import
 * below. The Dash knows nothing of it and its files are only read.
 */
export interface DashEvent {
	object: { key: string };
	/** Old mail: not listed as new. */
	read?: boolean;
}

const HEADER_BYTES = 64_000;
const LIST = 500;
const SEND_MAX = 100; // messages per sendBatch

/** Copies the mail into our bucket, so deleting it here or there leaves the other alone. Null: nothing left to store. */
export async function dashJob({ object: { key }, read }: DashEvent, env: Env): Promise<Job | null> {
	if (await env.DB.prepare("SELECT 1 FROM emails WHERE raw_key = ?").bind(key).first()) return null;
	const object = await env.DASH_MAIL?.get(key);
	if (!object) return null; // the Dash deleted it, or there is no second section any more
	const raw = await object.arrayBuffer();
	await env.MAIL.put(key, raw, { httpMetadata: { contentType: "message/rfc822" } });
	return { rawKey: key, to: recipient(raw), from: "", size: object.size, receivedAt: object.uploaded.toISOString(), dash: true, read };
}

/** The envelope recipient is only in the line Cloudflare adds on top of the message. */
export function recipient(raw: ArrayBuffer): string {
	const [header = ""] = new TextDecoder().decode(raw.slice(0, HEADER_BYTES)).replaceAll("\r\n", "\n").split("\n\n", 1);
	const lines = header.replace(/\n[ \t]+/g, " ").split("\n");
	const received = lines.find((line) => /^received:.* by cloudflare-email\.net\b/i.test(line)) ?? "";
	const to = lines.find((line) => /^to:/i.test(line)) ?? "";
	return (/ for <([^<>\s]+@[^<>\s]+)>/i.exec(received)?.[1] ?? /[^\s<>,;:"]+@[a-z0-9.-]+/i.exec(to)?.[0] ?? "unknown@unknown").toLowerCase();
}

export const dash = new Hono<AppEnv>();

/** Queues the mail that is still in the Dash's bucket and not here: {cursor?}; call again with the cursor until it is null. */
dash.post("/import", requireAdmin, async (c) => {
	const body = await c.req.json<{ cursor?: unknown }>().catch(() => null);
	if (!c.env.DASH_MAIL) return c.json({ error: "No second section" }, 404);
	const list = await c.env.DASH_MAIL.list({ prefix: "raw/", limit: LIST, ...(typeof body?.cursor === "string" && { cursor: body.cursor }) });
	const { results } = await c.env.DB.prepare("SELECT value AS key FROM json_each(?) WHERE value NOT IN (SELECT raw_key FROM emails)")
		.bind(JSON.stringify(list.objects.map((object) => object.key)))
		.all<{ key: string }>();
	for (let i = 0; i < results.length; i += SEND_MAX) {
		await c.env.QUEUE.sendBatch(results.slice(i, i + SEND_MAX).map(({ key }) => ({ body: { object: { key }, read: true } satisfies DashEvent })));
	}
	return c.json({ queued: results.length, cursor: list.truncated ? list.cursor : null });
});
