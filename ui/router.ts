import { useSyncExternalStore } from "react";
import { CONFIG } from "./config";

/** /mail (the Dash's mail: /dash)/<folder or label-id>/<mail id>?domain=&category=&filter=&q=  or /users, /domains, /keys, /rules(?dash=1), /settings, /password */
export interface Route {
	page: "mail" | "users" | "domains" | "keys" | "rules" | "settings" | "password";
	/** The section with the mail of the Dash. */
	dash: boolean;
	folder: string;
	id: number | null;
	/** The label looked at, instead of a folder. */
	label: number | null;
	/** Comma separated; empty is every domain. */
	domain: string;
	category: string;
	/** Comma separated: unread, unanswered, starred, files. */
	filter: string;
	q: string;
}

/** The section shown: the mail of the Dash and its rules, or ours. */
export const inDash = () => !!CONFIG.section && (/^\/dash(\/|$)/.test(location.pathname) || new URLSearchParams(location.search).get("dash") === "1");

const subscribe = (changed: () => void) => {
	addEventListener("popstate", changed);
	return () => removeEventListener("popstate", changed);
};

export function useRoute(): Route {
	useSyncExternalStore(subscribe, () => location.pathname + location.search);
	return readRoute();
}

export function readRoute(): Route {
	const { pathname, searchParams } = new URL(location.href);
	const [page = "", folder = "", id = ""] = pathname.split("/").filter(Boolean);
	const mail = page === "mail" || page === "dash";
	const known = /^(starred|sent|drafts|archive|spam|trash|label-\d+)$/.test(folder);
	return {
		dash: inDash(),
		page: page === "users" || page === "domains" || page === "keys" || page === "rules" || page === "settings" || page === "password" ? page : "mail",
		folder: mail && known ? folder : "inbox",
		id: Number(id) || null,
		label: (mail && Number(/^label-(\d+)$/.exec(folder)?.[1])) || null,
		domain: searchParams.get("domain") ?? "",
		category: searchParams.get("category") ?? "",
		filter: searchParams.get("filter") ?? "",
		q: searchParams.get("q") ?? "",
	};
}

/** The rules of the section shown; with conditions, a new rule. */
export function rulesPath(conditions: Record<string, string> = {}, dash = inDash()): string {
	const search = new URLSearchParams({ ...(dash && { dash: "1" }), ...conditions }).toString();
	return `/rules${search ? `?${search}` : ""}`;
}

export function go(path: string, replace = false): void {
	if (path === location.pathname + location.search) return;
	history[replace ? "replaceState" : "pushState"](null, "", path);
	dispatchEvent(new PopStateEvent("popstate"));
}

/** Stays in the section shown, unless told otherwise. */
export function mailPath({ dash = inDash(), folder = "inbox", id = null, domain = "", category = "", filter = "", q = "" }: Partial<Route>): string {
	const search = new URLSearchParams({ ...(domain && { domain }), ...(category && { category }), ...(filter && { filter }), ...(q && { q }) }).toString();
	return `/${dash ? "dash" : "mail"}/${folder}${id ? `/${id}` : ""}${search ? `?${search}` : ""}`;
}
