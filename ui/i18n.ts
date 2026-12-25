import { CONFIG } from "./config";
import { EN } from "./en";

/** Read once: choosing another language loads the page again. No DOM types here, tests import this too. */
const saved = (globalThis as { localStorage?: { getItem(key: string): string | null } }).localStorage?.getItem("language");
export const language: "vi" | "en" = saved === "en" || saved === "vi" ? saved : CONFIG.language;
export const locale = language === "en" ? "en-GB" : "vi-VN";

/** The Vietnamese text itself names a text; ui/en.ts has the English. {0} = the first value; in English {0|mail|mails} = by that number; {app}, {section} and {days} are those of ui/config.ts. */
export function t(text: keyof typeof EN, ...values: (string | number)[]): string {
	return (language === "en" ? EN[text] : text)
		.replace(/\{(app|section|days)\}/g, (_, name: "app" | "section" | "days") => String(CONFIG[name]))
		.replace(/\{(\d)\|([^|}]*)\|([^}]*)\}/g, (_, i, one, many) => (Number(String(values[i]).replace(/\D/g, "")) === 1 ? one : many))
		.replace(/\{(\d)\}/g, (_, i) => String(values[i]));
}
