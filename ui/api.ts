import { inDash, type Route } from "./router";
import { type Api, ApiError, type Email } from "./types";

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
	if (method !== "GET") early.clear(); // read before this change
	const response = await fetch(`/api${path}`, {
		method,
		headers: { "Content-Type": body instanceof File ? body.type || "application/octet-stream" : "application/json" },
		body: body === undefined || body instanceof File ? body : JSON.stringify(body),
	});
	if (!response.ok) {
		if (response.status === 401) mails.clear();
		if (response.status === 401 && path !== "/login") dispatchEvent(new Event("session-ended"));
		const answer = await response.json().catch(() => null);
		throw new ApiError(response.status, answer?.error ?? `HTTP ${response.status}`, answer?.detail);
	}
	return response.status === 204 ? (undefined as T) : response.json();
}

/** Answers asked for before they are needed, by path. Each is used once, and only for a few seconds. */
const early = new Map<string, Promise<unknown>>();
const EARLY_MS = 10_000;
function ahead(path: string): void {
	if (early.has(path)) return;
	const answer = call(path);
	const drop = () => void (early.get(path) === answer && early.delete(path));
	early.set(path, answer);
	answer.then(() => setTimeout(drop, EARLY_MS), drop);
}
function get<T>(path: string): Promise<T> {
	const answer = early.get(path) as Promise<T> | undefined;
	early.delete(path);
	return answer ?? call<T>(path);
}

/** The mails read last, whole: what is in a mail never changes. Its folder and marks do, those come with the conversation. */
const mails = new Map<number, Promise<Email>>();
const MAILS = 30;
function mail(id: number): Promise<Email> {
	const answer = mails.get(id) ?? call<Email>(`/emails/${id}`);
	const drop = () => void (mails.get(id) === answer && mails.delete(id));
	mails.delete(id);
	mails.set(id, answer); // now the newest
	if (mails.size > MAILS) mails.delete(mails.keys().next().value!);
	answer.then((email) => email.failed && drop(), drop);
	return answer;
}

const emailsPath = (filter: Record<string, string>) => `/emails?${new URLSearchParams(filter)}`;
const foldersPath = (dash: boolean, domain: string) => `/folders?${new URLSearchParams({ dash: dash ? "1" : "", domain })}`;
export const listOf = ({ dash, folder, label, domain, category, filter, q }: Route, cursor = "") => ({ dash: dash ? "1" : "", folder: label ? "" : folder, label: label ? String(label) : "", domain, category, filter, q, cursor });

/** Asks for a mail that is about to be opened. */
export function readyMail(id: number): void {
	ahead(`/emails/${id}/thread`);
	mail(id).catch(() => {});
}
/** Asks for what the first screen shows, without waiting to hear who is logged in. */
export function readyStart(route: Route): void {
	ahead("/domains");
	ahead(foldersPath(route.dash, route.domain));
	if (route.page !== "mail") return;
	if (route.folder !== "drafts" || route.q) ahead(emailsPath(listOf(route)));
	if (route.id) readyMail(route.id);
}

/** Labels, categories and rules are made and listed in the section shown. */
const section = () => (inDash() ? "?dash=1" : "");

export const api: Api = {
	me: () => call("/me"),
	login: (email, password) => call("/login", "POST", { email, password }),
	logout: () => { mails.clear(); return call("/logout", "POST", {}); },
	saveMe: (me) => call("/me", "PUT", me),
	pushKey: () => call("/push/key"),
	subscribe: (browser) => call("/push", "POST", browser),
	unsubscribe: () => call("/push", "DELETE"),
	testPush: (notice) => call("/push/test", "POST", notice),
	changePassword: (current, password) => call("/password", "POST", { current, password }),
	domains: () => get("/domains"),
	emails: (filter) => get(emailsPath(filter)),
	email: mail,
	thread: (id) => get(`/emails/${id}/thread`),
	translate: (id, to) => call(`/emails/${id}/translate`, "POST", { to }),
	update: (change) => call("/emails/update", "POST", change),
	deleteForever: (what) => call("/emails/delete", "POST", what),
	folders: (dash, domain) => get(foldersPath(dash, domain)),
	importDash: (cursor) => call("/dash/import", "POST", { cursor }),
	addLabel: (name, color) => call(`/labels${section()}`, "POST", { name, color }),
	saveLabel: ({ id, name, color }) => call(`/labels/${id}`, "PUT", { name, color }),
	deleteLabel: (id) => call(`/labels/${id}`, "DELETE"),
	label: (ids, add, remove) => call("/emails/labels", "POST", { ids, add, remove }),
	addKind: (name) => call(`/categories${section()}`, "POST", { name }),
	renameKind: (key, name) => call(`/categories/${key}${section()}`, "PUT", { name }),
	deleteKind: (key) => call(`/categories/${key}${section()}`, "DELETE"),
	categorise: (ids, category) => call("/emails/category", "POST", { ids, category }),
	countKind: (what) => call("/emails/category/clear", "POST", what),
	clearKind: (what) => call("/emails/category/clear", "POST", what),
	rules: () => call(`/rules${section()}`),
	saveRule: (id, rule) => (id === null ? call(`/rules${section()}`, "POST", rule) : call(`/rules/${id}`, "PUT", rule)),
	deleteRule: (id) => call(`/rules/${id}`, "DELETE"),
	runRule: (id, part) => call(`/rules/${id}/run${part ? `?part=${part}` : ""}`, "POST", {}),
	previewRule: (rule) => call(`/rules/preview${section()}`, "POST", rule),
	trashFitting: (rule) => call(`/rules/trash${section()}`, "POST", rule),
	ruleAddresses: (side) => call(`/rules/${side}${section()}`),
	learned: () => call(`/rules/senders${section()}`),
	saveLearned: (sender) => call(`/rules/senders${section()}`, "PUT", sender),
	deleteLearned: (sender) => call(`/rules/senders${section()}`, "DELETE", sender),
	drafts: () => call("/drafts"),
	draft: (id) => call(`/drafts/${id}`),
	newDraft: (input) => call("/drafts", "POST", input),
	saveDraft: (id, text) => call(`/drafts/${id}`, "PUT", text),
	deleteDraft: (id) => call(`/drafts/${id}`, "DELETE"),
	attach: (id, file) => call(`/drafts/${id}/attachments?${new URLSearchParams({ name: file.name })}`, "POST", file),
	detach: (id, file) => call(`/drafts/${id}/attachments/${file}`, "DELETE"),
	sendDraft: (id) => call(`/drafts/${id}/send`, "POST", {}),
	senders: () => call("/drafts/senders"),
	rawUrl: (id) => `/api/emails/${id}/raw`,
	attachmentUrl: (id, index) => `/api/emails/${id}/attachments/${index}`,
	users: () => call("/users"),
	saveUser: (id, user) => (id === null ? call("/users", "POST", user) : call(`/users/${id}`, "PUT", user)),
	resetPassword: (id) => call(`/users/${id}/password`, "POST", {}),
	deleteUser: (id) => call(`/users/${id}`, "DELETE"),
	allDomains: () => call("/admin/domains"),
	syncDomains: () => call("/admin/domains/sync", "POST", {}),
	checkDomains: (domains) => call("/admin/domains/check", "POST", { domains }),
	route: (domain, to, forwardTo) => call(`/admin/domains/${domain}/route`, "POST", { to, forward_to: forwardTo?.trim() ?? null }),
	setForward: (domain, forwardTo) => call(`/admin/domains/${domain}/forward`, "PUT", { forward_to: forwardTo.trim() }),
	setSender: (domain, sender) => call(`/admin/domains/${domain}/sender`, "PUT", sender),
	enableSending: (domain) => call(`/admin/domains/${domain}/sending`, "POST", {}),
	keys: () => call("/admin/keys"),
	addKey: (name) => call("/admin/keys", "POST", { name }),
	deleteKey: (id) => call(`/admin/keys/${id}`, "DELETE"),
	ai: () => call("/admin/ai"),
	saveAi: (outside) => call("/admin/ai", "PUT", outside),
	deleteAi: () => call("/admin/ai", "DELETE"),
};
