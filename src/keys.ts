import { type Context, Hono } from "hono";
import { type AppEnv, requireAdmin, sha256 } from "./auth";

const MAX_KEYS = 50;

/** Admin: the keys programs report domains with (domainHook). They open nothing else. */
export const keys = new Hono<AppEnv>();
keys.use(requireAdmin);

keys.get("/", async (c) => c.json((await c.env.DB.prepare("SELECT id, name, created_at, last_used_at FROM api_keys ORDER BY id").all()).results));

/** Answers the key itself, this one time. */
keys.post("/", async (c) => {
	const body = await c.req.json<{ name?: unknown }>().catch(() => null);
	const name = typeof body?.name === "string" ? body.name.trim() : "";
	if (!name || name.length > 60) return c.json({ error: "name: 1 to 60 characters" }, 400);
	const key = `mat_${crypto.getRandomValues(new Uint8Array(32)).toHex()}`;
	const { meta } = await c.env.DB.prepare("INSERT INTO api_keys (name, key_hash, created_at) SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM api_keys) < ?").bind(name, await sha256(key), new Date().toISOString(), MAX_KEYS).run();
	return meta.changes ? c.json({ key }, 201) : c.json({ error: `At most ${MAX_KEYS} keys` }, 409);
});

keys.delete("/:id", async (c) => {
	const { meta } = await c.env.DB.prepare("DELETE FROM api_keys WHERE id = ?").bind(Number(c.req.param("id"))).run();
	return meta.changes ? c.body(null, 204) : c.json({ error: "Not found" }, 404);
});

/** Whether the call carries one of the keys; noted as its last use. */
export async function hasKey(c: Context<AppEnv>): Promise<boolean> {
	const key = /^Bearer (\S+)$/.exec(c.req.header("Authorization") ?? "")?.[1];
	return !!key && (await c.env.DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE key_hash = ?").bind(new Date().toISOString(), await sha256(key)).run()).meta.changes > 0;
}
