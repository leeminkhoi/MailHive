import { type Context, Hono } from "hono";
import { type AppEnv, requireAdmin } from "./auth";
import { type CatchAll, CloudflareError, findZone, listZones, onboardSending, readCatchAll, receives, routingOn, sendingState, workerRule, writeCatchAll } from "./cloudflare";
import { hasKey } from "./keys";
import { isAddress } from "./text";

const CHECK_MAX = 25; // 3 calls each; Cloudflare allows 1,200 in 5 minutes, shared with every other use of the token

/** Admin: where the mail of each domain of the Cloudflare account goes, and which may send. */
export const domains = new Hono<AppEnv>();
domains.use(requireAdmin);
const failed = (error: Error, c: Context) => {
	console.error(c.req.method, c.req.path, error);
	return error instanceof CloudflareError || error.name === "TimeoutError" ? c.json({ error: error.message }, 502) : c.json({ error: "Server error" }, 500);
};
domains.onError(failed);

const COLUMNS = `domain, forward_to, routing, receives, target, sending, sending_error, error, checked_at, previous_rule, sender_name, sender_local, signature`;

function present(env: Env, row: Record<string, unknown> & { previous_rule: string | null }) {
	const { previous_rule, ...rest } = row;
	return { ...rest, default_forward: env.DEFAULT_FORWARD, previous: previous_rule ? receives(env, JSON.parse(previous_rule) as CatchAll) : null };
}

const read = async (env: Env, names: string[]) =>
	(await env.DB.prepare(`SELECT ${COLUMNS} FROM domains WHERE domain IN (SELECT value FROM json_each(?)) ORDER BY domain`).bind(JSON.stringify(names)).all<any>()).results.map((row) => present(env, row));

/** Last known state, no Cloudflare call. */
domains.get("/", async (c) => {
	const { results } = await c.env.DB.prepare(`SELECT ${COLUMNS} FROM domains WHERE zone_id IS NOT NULL ORDER BY domain`).all<any>();
	return c.json(results.map((row) => present(c.env, row)));
});

/** The list of domains read again from Cloudflare (not their state). */
domains.post("/sync", async (c) => {
	await sync(c.env);
	return c.body(null, 204);
});

async function sync(env: Env): Promise<void> {
	const zones = JSON.stringify([...(await listZones(env))].map(([domain, id]) => ({ domain, id })));
	await env.DB.batch([
		env.DB.prepare("UPDATE domains SET zone_id = NULL WHERE domain NOT IN (SELECT value ->> 'domain' FROM json_each(?))").bind(zones),
		env.DB.prepare(
			`INSERT INTO domains (domain, zone_id) SELECT value ->> 'domain', value ->> 'id' FROM json_each(?) WHERE true
			ON CONFLICT (domain) DO UPDATE SET zone_id = excluded.zone_id`,
		).bind(zones),
	]);
}

/** Every 10 minutes: domains set up outside this app (another tool, the Cloudflare site) can send without anybody opening the page. */
export async function learnDomains(env: Env): Promise<void> {
	await sync(env);
	const { results } = await env.DB.prepare(
		`SELECT domain, zone_id FROM domains WHERE zone_id IS NOT NULL AND (sending IS NOT 'on' OR receives IS NULL OR receives NOT IN ('mailhive', 'dash'))
		ORDER BY checked_at LIMIT ${CHECK_MAX}`,
	).all<{ domain: string; zone_id: string }>();
	await Promise.all(results.map((row) => check(env, row.domain, row.zone_id)));
}

/** The state of some domains read again: {domains: [...]}, at most 25. */
domains.post("/check", async (c) => {
	const body = await c.req.json<{ domains?: unknown }>().catch(() => null);
	const names = Array.isArray(body?.domains) ? body.domains.filter((d): d is string => typeof d === "string").slice(0, CHECK_MAX) : [];
	const { results } = await c.env.DB.prepare("SELECT domain, zone_id FROM domains WHERE zone_id IS NOT NULL AND domain IN (SELECT value FROM json_each(?))").bind(JSON.stringify(names)).all<{ domain: string; zone_id: string }>();
	await Promise.all(results.map((row) => check(c.env, row.domain, row.zone_id)));
	return c.json(await read(c.env, names));
});

/** Another tool has just set up {domain}: its state is read at once. Nothing in the call is believed but the name. */
export const domainHook = new Hono<AppEnv>();
domainHook.onError(failed);
domainHook.post("/", async (c) => {
	if (!(await hasKey(c))) return c.json({ error: "Wrong key" }, 401);
	const body = await c.req.json<{ domain?: unknown }>().catch(() => null);
	const domain = typeof body?.domain === "string" ? body.domain.trim().toLowerCase() : "";
	const zone = domain && (await findZone(c.env, domain));
	if (!zone) return c.json({ error: "Not a domain of this Cloudflare account" }, 404);
	await c.env.DB.prepare("INSERT INTO domains (domain, zone_id) VALUES (?, ?) ON CONFLICT (domain) DO UPDATE SET zone_id = excluded.zone_id").bind(domain, zone).run();
	await check(c.env, domain, zone);
	const { receives, sending, forward_to, error, sending_error } = (await read(c.env, [domain]))[0]! as Record<string, unknown>;
	return c.json({ receives, sending, forward_to, error: error ?? sending_error });
});

/** `forward`: where mail also goes when the domain is seen to have come here since the last check. */
async function check(env: Env, domain: string, zone: string, forward: string | null = env.DEFAULT_FORWARD || null): Promise<void> {
	const [routing, rule, sending] = await Promise.allSettled([routingOn(env, zone), readCatchAll(env, zone), sendingState(env, zone, domain)]);
	const failed = [routing, rule].find((r) => r.status === "rejected");
	const now = rule.status === "fulfilled" ? receives(env, rule.value) : { receives: null, target: null };
	await env.DB.prepare(
		`UPDATE domains SET forward_to = CASE WHEN ? = 'mailhive' AND receives IS NOT 'mailhive' THEN coalesce(forward_to, ?) ELSE forward_to END,
		routing = ?, receives = ?, target = ?, sending = ?, sending_error = ?, error = ?, checked_at = ? WHERE domain = ?`,
	)
		.bind(
			now.receives,
			forward,
			routing.status === "fulfilled" ? Number(routing.value) : null,
			now.receives,
			now.target,
			sending.status === "fulfilled" ? sending.value : null,
			sending.status === "rejected" ? String(sending.reason?.message ?? sending.reason) : null,
			failed ? String(failed.reason?.message ?? failed.reason) : null,
			new Date().toISOString(),
			domain,
		)
		.run();
}

async function find(c: Context<AppEnv>) {
	const domain = c.req.param("domain") ?? "";
	return c.env.DB.prepare("SELECT domain, zone_id, forward_to, previous_rule FROM domains WHERE domain = ? AND zone_id IS NOT NULL")
		.bind(domain)
		.first<{ domain: string; zone_id: string; forward_to: string | null; previous_rule: string | null }>();
}

/** undefined = not a usable value; "" becomes null (no forwarding). */
function address(value: unknown): string | null | undefined {
	if (value === null || value === "") return null;
	return typeof value === "string" && value.length <= 254 && /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(value.trim()) ? value.trim().toLowerCase() : undefined;
}

/** {to: "mailhive", forward_to} takes the domain's catch-all; {to: "previous"} gives it back as it was; {to: "dash"}. */
domains.post("/:domain/route", async (c) => {
	const row = await find(c);
	if (!row) return c.json({ error: "Not found" }, 404);
	const body = await c.req.json<{ to?: unknown; forward_to?: unknown }>().catch(() => null);
	const { env } = c;
	if (!(await routingOn(env, row.zone_id))) return c.json({ error: "Email Routing is off" }, 409);

	if (body?.to === "mailhive") {
		if (!env.WORKER_NAME) return c.json({ error: "Deployed without its name: use npm run deploy" }, 500); // the mail would go nowhere
		const forwardTo = address(body.forward_to ?? null);
		if (forwardTo === undefined) return c.json({ error: "forward_to: a valid address" }, 400);
		const current = await readCatchAll(env, row.zone_id);
		// Saved before the switch, so the first mail already finds its forwarding. Already ours: the older rule is kept.
		const previous = current && receives(env, current).receives !== "mailhive" ? JSON.stringify(current) : row.previous_rule;
		if (env.CLOUDFLARE_WRITES === "on") await env.DB.prepare("UPDATE domains SET forward_to = ?, previous_rule = ? WHERE domain = ?").bind(forwardTo, previous, row.domain).run();
		await writeCatchAll(env, row.zone_id, workerRule(env.WORKER_NAME));
	} else if (body?.to === "previous" && row.previous_rule) {
		await writeCatchAll(env, row.zone_id, JSON.parse(row.previous_rule) as CatchAll);
	} else if (body?.to === "dash" && env.SECTION_WORKER) {
		await writeCatchAll(env, row.zone_id, workerRule(env.SECTION_WORKER));
	} else {
		return c.json({ error: "to: mailhive, previous or dash" }, 400);
	}
	await check(env, row.domain, row.zone_id, null); // what was asked for is saved already, also "no forwarding"
	return c.json((await read(env, [row.domain]))[0]);
});

domains.put("/:domain/forward", async (c) => {
	const row = await find(c);
	if (!row) return c.json({ error: "Not found" }, 404);
	const forwardTo = address((await c.req.json<{ forward_to?: unknown }>().catch(() => null))?.forward_to);
	if (forwardTo === undefined) return c.json({ error: "forward_to: a valid address" }, 400);
	await c.env.DB.prepare("UPDATE domains SET forward_to = ? WHERE domain = ?").bind(forwardTo, row.domain).run();
	return c.json((await read(c.env, [row.domain]))[0]);
});

/** How mail from this domain is signed: {name, local, signature}, each may be empty. */
domains.put("/:domain/sender", async (c) => {
	const row = await find(c);
	if (!row) return c.json({ error: "Not found" }, 404);
	const body = await c.req.json<Record<string, unknown>>().catch(() => null);
	const [name, local, signature] = [body?.name, body?.local, body?.signature].map((value) => (typeof value === "string" ? value.trim() : ""));
	if (name!.length > 100 || /[\r\n<>"]/.test(name!)) return c.json({ error: "name: up to 100 characters" }, 400);
	if (local && !isAddress(`${local}@${row.domain}`)) return c.json({ error: "local: the part of an address before @" }, 400);
	if (signature!.length > 2000) return c.json({ error: "signature: up to 2000 characters" }, 400);
	await c.env.DB.prepare("UPDATE domains SET sender_name = ?, sender_local = ?, signature = ? WHERE domain = ?").bind(name || null, local!.toLowerCase() || null, signature || null, row.domain).run();
	return c.json((await read(c.env, [row.domain]))[0]);
});

domains.post("/:domain/sending", async (c) => {
	const row = await find(c);
	if (!row) return c.json({ error: "Not found" }, 404);
	const { added, conflicts } = await onboardSending(c.env, row.zone_id, row.domain);
	await check(c.env, row.domain, row.zone_id);
	return c.json({ domain: (await read(c.env, [row.domain]))[0], added, conflicts });
});
