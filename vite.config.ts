import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { unstable_readConfig } from "wrangler";

const { vars } = unstable_readConfig({ config: "wrangler.jsonc" });
const text = (key: string) => String(vars[key] ?? "");
const app = text("APP_NAME") || "Mail";
const config = { app, section: text("SECTION_NAME"), language: text("LANGUAGE") === "vi" ? "vi" : "en", days: Number(vars.RETENTION_DAYS), version: JSON.parse(readFileSync("package.json", "utf8")).version as string };

/** The name of the app in the page and in the manifest a phone reads. */
const names: Plugin = {
	name: "names",
	transformIndexHtml: (html) => html.replaceAll("%APP_NAME%", app.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`)).replace('<html lang="en">', `<html lang="${config.language}">`),
	generateBundle() {
		const manifest = {
			name: app,
			short_name: app,
			id: "/",
			start_url: "/",
			scope: "/",
			display: "standalone",
			background_color: "#f3f5f8",
			theme_color: "#f3f5f8",
			icons: [192, 512].map((size) => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: "image/png" })),
		};
		this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: JSON.stringify(manifest) });
	},
};

export default defineConfig({
	root: "ui",
	plugins: [react(), names],
	define: { __CONFIG__: JSON.stringify(config) },
	build: { outDir: "../dist", emptyOutDir: true },
});
