import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			wrangler: { configPath: "./wrangler.jsonc" },
			remoteBindings: false, // tests never reach Cloudflare: Workers AI is stood in for
			miniflare: { r2Buckets: ["MAIL", "DASH_MAIL"], bindings: { WORKER_NAME: "mailhive", SECTION_NAME: "Dash", SECTION_WORKER: "other-mail-worker", DEFAULT_FORWARD: "all@example.net", CLOUDFLARE_API_TOKEN: "test-token", CLOUDFLARE_WRITES: "off", TEST_MIGRATIONS: await readD1Migrations("migrations") } },
		})),
	],
});
