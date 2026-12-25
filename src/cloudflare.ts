const API = "https://api.cloudflare.com/client/v4";

export class CloudflareError extends Error {}

export interface CatchAll {
	name?: string;
	enabled: boolean;
	matchers: { type: string }[];
	actions: { type: string; value?: string[] }[];
}
export interface DnsRecord {
	type: string;
	name: string;
	content: string;
	priority?: number;
}
interface SendingDomain {
	tag?: string;
	id?: string;
	name: string;
	enabled: boolean;
}

/** One Cloudflare API call. Local runs only read: they have their own database but the same real domains. */
async function call<T>(env: Env, path: string, method = "GET", body?: unknown): Promise<{ result: T; pages: number }> {
	if (method !== "GET" && (env.CLOUDFLARE_WRITES as string) !== "on") throw new CloudflareError("Bản chạy thử chỉ xem, không đổi gì trên Cloudflare.");
	const response = await fetch(API + path, {
		method,
		headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(20_000),
	});
	const answer = await response.json<any>().catch(() => null);
	if (!response.ok || !answer?.success) {
		const errors = (answer?.errors ?? []).map((e: any) => `${e.code ?? ""} ${e.message ?? ""}`.trim()).join("; ");
		throw new CloudflareError(`Cloudflare ${response.status}${errors ? `: ${errors}` : ""}`);
	}
	return { result: answer.result, pages: answer.result_info?.total_pages ?? 1 };
}

/** Every zone of the account: domain → zone id. */
export async function listZones(env: Env): Promise<Map<string, string>> {
	const page = (n: number) => call<{ id: string; name: string }[]>(env, `/zones?per_page=50&page=${n}`);
	const first = await page(1);
	const rest = await Promise.all(Array.from({ length: first.pages - 1 }, (_, i) => page(i + 2)));
	return new Map([first, ...rest].flatMap(({ result }) => result.map((zone) => [zone.name.toLowerCase(), zone.id] as const)));
}

export const findZone = async (env: Env, domain: string) =>
	(await call<{ id: string; name: string }[]>(env, `/zones?name=${encodeURIComponent(domain)}`)).result.find((zone) => zone.name.toLowerCase() === domain)?.id;

export const routingOn = async (env: Env, zone: string) => (await call<{ enabled: boolean }>(env, `/zones/${zone}/email/routing`)).result.enabled === true;
export const readCatchAll = async (env: Env, zone: string) => (await call<CatchAll | null>(env, `/zones/${zone}/email/routing/rules/catch_all`)).result;

export async function writeCatchAll(env: Env, zone: string, rule: CatchAll): Promise<void> {
	await call(env, `/zones/${zone}/email/routing/rules/catch_all`, "PUT", { name: rule.name ?? "", enabled: rule.enabled, matchers: rule.matchers, actions: rule.actions });
}

export const workerRule = (worker: string): CatchAll => ({ name: `To ${worker}`, enabled: true, matchers: [{ type: "all" }], actions: [{ type: "worker", value: [worker] }] });

export type Receives = "mailhive" | "dash" | "worker" | "forward" | "drop" | "off";

/** Where a catch-all rule sends the mail. */
export function receives(env: Env, rule: CatchAll | null): { receives: Receives; target: string | null } {
	const action = rule?.enabled ? rule.actions[0] : undefined;
	const target = action?.value?.[0] ?? null;
	if (action?.type === "worker") {
		if (target === env.WORKER_NAME) return { receives: "mailhive", target: null };
		if (target && target === env.SECTION_WORKER) return { receives: "dash", target: null };
		return { receives: "worker", target };
	}
	if (action?.type === "forward") return { receives: "forward", target };
	return { receives: action?.type === "drop" ? "drop" : "off", target: null };
}

const findSending = async (env: Env, zone: string, domain: string) =>
	(await call<SendingDomain[]>(env, `/zones/${zone}/email/sending/subdomains`)).result.find((d) => d.name.toLowerCase().replace(/\.$/, "") === domain);

export async function sendingState(env: Env, zone: string, domain: string): Promise<"on" | "off" | "none"> {
	const found = await findSending(env, zone, domain);
	return found ? (found.enabled ? "on" : "off") : "none";
}

/**
 * Turns Email Sending on for the domain and adds the DNS records it lacks. Existing records are never changed; only the
 * DMARC p=reject that Cloudflare itself adds on turning it on becomes p=none (why: planDns).
 */
export async function onboardSending(env: Env, zone: string, domain: string): Promise<{ added: string[]; conflicts: string[] }> {
	const recordsAt = async (name: string) => (await call<(DnsRecord & { id: string })[]>(env, `/zones/${zone}/dns_records?per_page=100&name=${encodeURIComponent(name)}`)).result;
	const isDmarc = (record: DnsRecord) => record.type === "TXT" && /^"?v=dmarc1/i.test(record.content.trim());
	let sending = await findSending(env, zone, domain);
	const hadDmarc = sending?.enabled || (await recordsAt(`_dmarc.${domain}`)).some(isDmarc);
	if (!sending?.enabled) sending = (await call<SendingDomain>(env, `/zones/${zone}/email/sending/subdomains`, "POST", { name: domain })).result;
	const tag = sending.tag ?? sending.id;
	if (!tag) throw new CloudflareError("Cloudflare did not return the sending domain.");

	const wanted = (await call<DnsRecord[]>(env, `/zones/${zone}/email/sending/subdomains/${tag}/dns`)).result;
	const names = [...new Set(wanted.map((record) => fullName(record.name, domain)))];
	const existing = (await Promise.all(names.map(recordsAt))).flat();
	for (const record of hadDmarc ? [] : existing.filter(isDmarc)) await call(env, `/zones/${zone}/dns_records/${record.id}`, "PATCH", { content: relaxed(record.content) });
	const plan = planDns(wanted, existing, domain);
	for (const record of plan.add) await call(env, `/zones/${zone}/dns_records`, "POST", { ...record, ttl: 1, comment: `${env.APP_NAME}: Cloudflare Email Sending` });
	return { added: plan.add.map((record) => `${record.type} ${record.name}`), conflicts: plan.conflicts };
}

const relaxed = (dmarc: string) => dmarc.replace(/\b(s?p)\s*=\s*\w+/gi, "$1=none");

function fullName(name: string, zone: string): string {
	const clean = name.trim().toLowerCase().replace(/\.$/, "");
	if (clean === "" || clean === "@") return zone;
	return clean === zone || clean.endsWith(`.${zone}`) ? clean : `${clean}.${zone}`;
}

/** TXT content without the quotes around it, also split in "a" "b" parts. */
function unquote(content: string): string {
	const text = content.trim();
	return /^"(?:[^"\\]|\\.)*"(?:\s+"(?:[^"\\]|\\.)*")*$/.test(text) ? [...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join("") : text;
}

/**
 * Which wanted records to add. A second SPF at one name would break both, and a CNAME allows nothing beside it: reported
 * as conflicts. An existing DMARC is the owner's policy and is kept; a new one is added with p=none, because
 * Cloudflare's p=reject would get mail refused that is sent as the shop from anywhere else (Gmail "Send mail as").
 */
export function planDns(wanted: DnsRecord[], existing: DnsRecord[], zone: string): { add: DnsRecord[]; conflicts: string[] } {
	const clean = (r: DnsRecord): DnsRecord => {
		const type = r.type.toUpperCase();
		return { type, name: fullName(r.name, zone), content: type === "TXT" ? unquote(r.content) : r.content.trim().replace(/\.$/, ""), ...(type === "MX" ? { priority: r.priority ?? 10 } : {}) };
	};
	const have = existing.map(clean);
	const add: DnsRecord[] = [];
	const conflicts: string[] = [];
	for (const want of wanted.map(clean)) {
		const same = have.filter((r) => r.name === want.name);
		const starts = (prefix: string) => (r: DnsRecord) => r.type === "TXT" && r.content.toLowerCase().startsWith(prefix);
		if (same.some((r) => r.type === want.type && r.content.toLowerCase() === want.content.toLowerCase())) continue;
		if (starts("v=dmarc1")(want)) {
			if (same.some(starts("v=dmarc1"))) continue;
			want.content = relaxed(want.content);
		}
		if ((starts("v=spf1")(want) && same.some(starts("v=spf1"))) || (want.type === "CNAME" ? same.length > 0 : same.some((r) => r.type === "CNAME"))) {
			conflicts.push(`${want.type} ${want.name}`);
			continue;
		}
		add.push(want);
	}
	return { add, conflicts };
}
