import type { CSSProperties } from "react";

// One colour per domain, the same everywhere; labels choose from them too. All readable as text on white.
export const COLOURS = ["#1f63b5", "#b3481e", "#2b7a4b", "#8a3f97", "#8a6410", "#0f7480", "#b02a5b", "#5a55b8"];

/** From the name alone, so a domain keeps its colour on every page. */
export function domainStyle(domain: string): CSSProperties {
	let hash = 0;
	for (const char of domain) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
	return { "--slot": COLOURS[hash % COLOURS.length] } as CSSProperties;
}
