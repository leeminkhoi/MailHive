/** From "vars" of wrangler.jsonc, put here by vite.config.ts when the app is built; these are for the tests. */
export const CONFIG = {
	/** The name of the app. */
	app: "Mail",
	/** The section with the mail of another Worker; "" = there is none. */
	section: "",
	language: "en" as "vi" | "en",
	/** Days a mail is kept. */
	days: 30,
	/** Of MailHive, from package.json. */
	version: "0.0.0",
	...(typeof __CONFIG__ === "undefined" ? {} : __CONFIG__),
};
declare const __CONFIG__: { app: string; section: string; language: "vi" | "en"; days: number; version: string };
