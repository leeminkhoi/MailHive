/** What is not in wrangler.jsonc, from which the other types are made. */
interface Given {
	/** The name this Worker is deployed under: scripts/deploy.mjs. */
	WORKER_NAME: string;
	CLOUDFLARE_API_TOKEN: string;
	/** The first admin, made at their first login (src/auth.ts). */
	ADMIN_EMAIL?: string;
	ADMIN_PASSWORD?: string;
	/** Only with a second section. */
	DASH_MAIL?: R2Bucket;
}
interface Env extends Given {}
declare namespace Cloudflare {
	interface Env extends Given {}
}
