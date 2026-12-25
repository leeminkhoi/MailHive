import { CONFIG } from "./config";
import { language } from "./i18n";

/** How the app looks: the first of each is the default, the CSS reads them from <html data-…>. Kept in this browser, so every device can differ. translation: what mails are translated into, whatever the language of the app. */
export const LOOKS = { theme: ["light", "dark", "system"], size: ["normal", "small", "large"], density: ["roomy", "compact"], translation: CONFIG.language === "en" ? ["en", "vi"] : ["vi", "en"] } as const;
export type Look = keyof typeof LOOKS;

const root = document.documentElement;
/** The bar of the phone above the app has the colour of the frame (--side). */
function tint(): void {
	const frame = { light: "#f3f5f8", dark: "#111316" };
	for (const meta of document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]"))
		meta.content = frame[root.dataset.theme === "system" ? (meta.media.includes("dark") ? "dark" : "light") : (root.dataset.theme as "light" | "dark")];
}
export const look = (key: Look): string => root.dataset[key]!;
export function setLook(key: Look, value: string): void {
	localStorage.setItem(key, value);
	root.dataset[key] = value;
	tint();
}
export function setLanguage(to: string): void {
	localStorage.setItem("language", to);
	location.reload();
}

root.lang = language;
for (const key of Object.keys(LOOKS) as Look[]) {
	const saved = localStorage.getItem(key) ?? "";
	root.dataset[key] = (LOOKS[key] as readonly string[]).includes(saved) ? saved : LOOKS[key][0];
}
tint();
