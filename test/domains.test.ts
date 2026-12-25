import { applyD1Migrations, createExecutionContext, type D1Migration, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import { createSession } from "../src/auth";
import { type CatchAll, planDns, workerRule } from "../src/cloudflare";
import worker from "../src/index";

const live = { ...env, CLOUDFLARE_WRITES: "on" } as Env;
const forwardRule: CatchAll = { name: "main", enabled: true, matchers: [{ type: "all" }], actions: [{ type: "forward", value: ["main@example.net"] }] };

// A small Cloudflare: zones z0…, their catch-all rule and routing switch, sending domains, DNS.
let rules: Record<string, CatchAll>;
let routing: Record<string, boolean>;
let writes: { method: string; path: string; body: any }[];
let refuse: RegExp | null;
let dmarc: { type: string; name: string; id: string; content: string }[];
vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
	const { pathname, searchParams } = new URL(url);
	const path = pathname.replace("/client/v4", "");
	const ok = (result: unknown, total_pages = 1) => Response.json({ success: true, result, result_info: { total_pages } });
	if (refuse?.test(path)) return Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }, { status: 403 });
	if (init.method !== "GET") writes.push({ method: init.method!, path, body: JSON.parse(init.body as string) });
	if (path === "/zones" && searchParams.has("name")) return ok([{ id: "z0", name: "a.com" }].filter((zone) => zone.name === searchParams.get("name")));
	if (path === "/zones") return ok(searchParams.get("page") === "1" ? [{ id: "z0", name: "a.com" }] : [{ id: "z1", name: "b.com" }], 2);
	const zone = path.split("/")[2]!;
	if (path.endsWith("/email/routing")) return ok({ enabled: routing[zone] });
	if (path.endsWith("/catch_all")) {
		if (init.method === "PUT") rules[zone] = writes.at(-1)!.body;
		return ok(rules[zone]);
	}
	// Turning sending on, Cloudflare adds a strict DMARC by itself when there is none.
	if (path.endsWith("/subdomains") && init.method === "POST" && !dmarc.length) dmarc = [{ id: "d1", type: "TXT", name: "_dmarc.a.com", content: '"v=DMARC1; p=reject;"' }];
	if (path.endsWith("/dns_records/d1")) return ok((dmarc[0]!.content = writes.at(-1)!.body.content));
	if (path.endsWith("/subdomains")) return ok(init.method === "POST" ? { tag: "t", name: "a.com", enabled: true } : []);
	if (path.endsWith("/subdomains/t/dns")) return ok([{ type: "TXT", name: "@", content: "v=spf1 new" }, { type: "MX", name: "bounce", content: "mx.example.", priority: 5 }, { type: "TXT", name: "_dmarc.a.com", content: '"v=DMARC1; p=reject;"' }]);
	if (searchParams.get("name") === "_dmarc.a.com") return ok(dmarc);
	if (path.endsWith("/dns_records")) return ok(searchParams.get("name") === "a.com" ? [{ type: "TXT", name: "a.com", content: '"v=spf1 old"' }] : []);
	return Response.json({ success: false }, { status: 404 });
});

let admin: string;
let staff: string;
beforeEach(async () => {
	await reset();
	await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS);
	await env.DB.prepare("INSERT INTO users (id, email, name, role, password_hash, must_change, created_at) VALUES (1, 'a', 'a', 'admin', '', 0, ''), (2, 'b', 'b', 'all', '', 0, '')").run();
	[admin, staff] = [await createSession(env, 1), await createSession(env, 2)];
	rules = { z0: workerRule("other-mail-worker"), z1: structuredClone(forwardRule) };
	routing = { z0: true, z1: true };
	writes = [];
	refuse = null;
	dmarc = [];
});

async function call(method: string, path: string, body?: unknown, { as = admin, on = live }: { as?: string; on?: Env } = {}) {
	const request = new Request(`https://mail.test/api/admin/domains${path}`, { method, headers: { Cookie: `__Host-session=${as}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
	return worker.fetch(request as Parameters<typeof worker.fetch>[0], on, createExecutionContext());
}
const json = async (response: Promise<Response>) => (await response).json<any>();

it("is for admins only", async () => {
	for (const [method, path] of [["GET", ""], ["POST", "/sync"], ["POST", "/check"], ["POST", "/a.com/route"], ["PUT", "/a.com/forward"], ["POST", "/a.com/sending"]] as const) {
		expect((await call(method, path, method === "GET" ? undefined : {}, { as: staff })).status, path).toBe(403);
	}
	expect(writes).toEqual([]);
});

it("lists every zone and reads where its mail goes", async () => {
	await call("POST", "/sync");
	expect((await json(call("GET", ""))).map((d: any) => [d.domain, d.receives])).toEqual([["a.com", null], ["b.com", null]]);
	expect(await json(call("POST", "/check", { domains: ["a.com", "b.com", "unknown.com"] }))).toMatchObject([
		{ domain: "a.com", routing: 1, receives: "dash", sending: "none" },
		{ domain: "b.com", receives: "forward", target: "main@example.net" },
	]);
});

it("switches Dash → MailHive → Dash, and back to an older rule exactly", async () => {
	await call("POST", "/sync");
	expect(await json(call("POST", "/a.com/route", { to: "mailhive", forward_to: "Me@Example.net" }))).toMatchObject({ receives: "mailhive", forward_to: "me@example.net", previous: { receives: "dash" } });
	expect(rules.z0!.actions).toEqual([{ type: "worker", value: ["mailhive"] }]);
	expect(await json(call("POST", "/a.com/route", { to: "dash" }))).toMatchObject({ receives: "dash" });
	expect(rules.z0!.actions).toEqual([{ type: "worker", value: ["other-mail-worker"] }]);

	await call("POST", "/b.com/route", { to: "mailhive" });
	await call("POST", "/b.com/route", { to: "mailhive" }); // pressed twice: the older rule is not lost
	expect(await json(call("POST", "/b.com/route", { to: "previous" }))).toMatchObject({ receives: "forward", target: "main@example.net" });
	expect(rules.z1).toEqual(forwardRule);
});

it("learns by itself of a domain set up outside, with the default forwarding once", async () => {
	const learn = () => worker.scheduled({ cron: "*/10 * * * *" } as ScheduledController, live);
	const forward = () => env.DB.prepare("SELECT forward_to FROM domains WHERE domain = 'a.com'").first("forward_to");
	await learn();
	expect(await forward()).toBeNull(); // the Dash has it
	rules.z0 = workerRule("mailhive");
	await learn();
	expect(await forward()).toBe(env.DEFAULT_FORWARD);
	await call("PUT", "/a.com/forward", { forward_to: "" });
	await learn();
	expect(await forward()).toBeNull();
	// Moved here with the field left empty: stays empty.
	expect(await json(call("POST", "/b.com/route", { to: "mailhive", forward_to: "" }))).toMatchObject({ receives: "mailhive", forward_to: null });
	expect(writes.map((w) => w.method)).toEqual(["PUT"]);
});

it("another tool reports a domain: known at once, only with a key that was not revoked", async () => {
	const keys = (method: string, path = "", body?: unknown, as = admin) => worker.fetch(new Request(`https://mail.test/api/admin/keys${path}`, { method, headers: { Cookie: `__Host-session=${as}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }) as Parameters<typeof worker.fetch>[0], live, createExecutionContext());
	for (const method of ["GET", "POST"]) expect((await keys(method, "", method === "POST" ? { name: "x" } : undefined, staff)).status).toBe(403);
	expect((await keys("DELETE", "/1", undefined, staff)).status).toBe(403);
	expect((await keys("POST", "", { name: " " })).status).toBe(400);
	const { key } = await (await keys("POST", "", { name: "home" })).json<any>();
	const list = async () => (await keys("GET")).json<any>();
	expect(await list()).toEqual([{ id: 1, name: "home", created_at: expect.any(String), last_used_at: null }]);
	const report = async (domain: string, key?: string) => worker.fetch(new Request("https://mail.test/api/hook/domain", { method: "POST", headers: { "Content-Type": "application/json", ...(key && { Authorization: `Bearer ${key}` }) }, body: JSON.stringify({ domain }) }) as Parameters<typeof worker.fetch>[0], live, createExecutionContext());
	rules.z0 = workerRule("mailhive");
	expect((await report("a.com")).status).toBe(401);
	expect((await report("a.com", "wrong")).status).toBe(401);
	expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM domains").first("n")).toBe(0);
	expect((await report("other.com", key)).status).toBe(404);
	expect(await json(report("A.com ", key))).toEqual({ receives: "mailhive", sending: "none", forward_to: env.DEFAULT_FORWARD, error: null });
	expect((await list())[0].last_used_at).not.toBeNull();
	expect((await keys("DELETE", "/1")).status).toBe(204);
	expect((await report("a.com", key)).status).toBe(401);
	expect(writes).toEqual([]);
});

it("changes nothing when it must not", async () => {
	await call("POST", "/sync");
	routing.z0 = false;
	expect((await call("POST", "/a.com/route", { to: "mailhive" })).status).toBe(409);
	expect((await call("POST", "/b.com/route", { to: "mailhive", forward_to: "nonsense" })).status).toBe(400);
	expect((await call("POST", "/b.com/route", { to: "previous" })).status).toBe(400);
	expect((await call("POST", "/other.com/route", { to: "mailhive" })).status).toBe(404);
	// A local run: real domains, so read only.
	const local = { ...env, CLOUDFLARE_WRITES: "off" } as unknown as Env;
	expect((await call("POST", "/b.com/route", { to: "mailhive", forward_to: "x@example.net" }, { on: local })).status).toBe(502);
	expect((await call("POST", "/b.com/sending", {}, { on: local })).status).toBe(502);
	expect(await env.DB.prepare("SELECT forward_to FROM domains WHERE domain = 'b.com'").first("forward_to")).toBeNull();
	expect(writes).toEqual([]);
});

it("turns sending on, adds only missing DNS", async () => {
	await call("POST", "/sync");
	expect(await json(call("POST", "/a.com/sending", {}))).toMatchObject({ added: ["MX bounce.a.com"], conflicts: ["TXT a.com"] });
	expect(writes.map((w) => w.path)).toEqual(["/zones/z0/email/sending/subdomains", "/zones/z0/dns_records/d1", "/zones/z0/dns_records"]);
	expect(dmarc[0]!.content).toBe('"v=DMARC1; p=none;"');
	expect(writes[2]!.body).toMatchObject({ type: "MX", name: "bounce.a.com", content: "mx.example", priority: 5 });
});

it("turning sending on leaves a DMARC that was there", async () => {
	await call("POST", "/sync");
	dmarc = [{ id: "d1", type: "TXT", name: "_dmarc.a.com", content: '"v=DMARC1; p=quarantine;"' }];
	expect((await call("POST", "/a.com/sending", {})).status).toBe(200);
	expect(dmarc[0]!.content).toBe('"v=DMARC1; p=quarantine;"');
});

it("a token without the sending right still shows receiving", async () => {
	await call("POST", "/sync");
	refuse = /sending/;
	expect((await json(call("POST", "/check", { domains: ["a.com"] })))[0]).toMatchObject({ receives: "dash", error: null, sending: null, sending_error: "Cloudflare 403: 10000 Authentication error" });
});

it("DNS plan: keeps a DMARC, relaxes a new one, never adds beside a CNAME", () => {
	const dmarc = { type: "TXT", name: "_dmarc", content: '"v=DMARC1; p=reject; sp=reject;"' };
	expect(planDns([dmarc], [], "a.com").add).toEqual([{ type: "TXT", name: "_dmarc.a.com", content: "v=DMARC1; p=none; sp=none;" }]);
	expect(planDns([dmarc], [{ type: "TXT", name: "_dmarc.a.com", content: "v=DMARC1; p=quarantine" }], "a.com")).toEqual({ add: [], conflicts: [] });
	const key = { type: "TXT", name: "k._domainkey", content: '"abc" "def"' };
	expect(planDns([key], [{ type: "TXT", name: "k._domainkey.a.com", content: "abcdef" }], "a.com")).toEqual({ add: [], conflicts: [] });
	expect(planDns([key], [{ type: "CNAME", name: "k._domainkey.a.com", content: "x" }], "a.com").conflicts).toEqual(["TXT k._domainkey.a.com"]);
});
