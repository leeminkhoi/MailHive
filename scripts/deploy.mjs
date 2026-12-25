// npm run deploy: makes what is missing (queues, database, bucket), updates the database, then deploys dist/ and the Worker.
import { spawnSync } from "node:child_process";
import { unstable_readConfig } from "wrangler";

const config = unstable_readConfig({ config: "wrangler.jsonc" });
// "Deploy to Cloudflare" lets people pick another name than the one in the file.
const name = process.env.WRANGLER_CI_OVERRIDE_NAME || config.name;

const wrangler = (...args) => spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args], { stdio: "inherit" }).status === 0;
const must = (...args) => {
	if (!wrangler(...args)) process.exit(1);
};

console.log("Making what is missing. An error that something exists already is fine.");
for (const { queue } of config.queues.consumers ?? []) wrangler("queues", "create", queue);
for (const { bucket_name } of config.r2_buckets.filter(({ binding }) => binding === "MAIL")) wrangler("r2", "bucket", "create", bucket_name, "--update-config=false");
const [database] = config.d1_databases;
if (!database.database_id) wrangler("d1", "create", database.database_name, "--update-config=false");

must("d1", "migrations", "apply", "DB", "--remote");
must("deploy", "--var", `WORKER_NAME:${name}`);
