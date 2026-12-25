import { app } from "./api";
import { type DashEvent, dashJob } from "./dash";
import { learnDomains } from "./domains";
import { type Job, forwardAddress, store, storeFailed } from "./inbound";
import { prune } from "./prune";

const DOMAINS_CRON = "*/10 * * * *"; // as in wrangler.jsonc; so is the name of the dead letter queue: …-dlq

export default {
	fetch: app.fetch,

	/**
	 * Keeps the raw message, queues it, then forwards it. When it cannot be kept, forwarding alone still delivers it.
	 * Neither worked: thrown, so Cloudflare answers a temporary 4xx and the sender's server tries again (setReject would
	 * refuse the mail for good).
	 */
	async email(message, env) {
		const receivedAt = new Date().toISOString();
		const rawKey = `raw/${receivedAt.slice(0, 10).replaceAll("-", "/")}/${crypto.randomUUID()}.eml`;
		let failure: unknown;
		try {
			const raw = await new Response(message.raw).arrayBuffer();
			await env.MAIL.put(rawKey, raw, { httpMetadata: { contentType: "message/rfc822" } });
			await env.QUEUE.send({ rawKey, to: message.to, from: message.from, size: message.rawSize, receivedAt });
		} catch (error) {
			failure = error;
			console.error("not stored", rawKey, message.to, error);
		}

		let forwarded = false;
		try {
			const target = await forwardAddress(env, message.to);
			if (target) {
				await message.forward(target);
				forwarded = true;
			}
		} catch (error) {
			// Stored: only logged, a retry by the sender would store the mail twice.
			console.error("forward failed", rawKey, message.to, error);
		}
		if (failure && !forwarded) throw failure;
	},

	/** One at a time: ten 25 MB messages parsed together would not fit in the Worker's 128 MB. */
	async queue(batch, env) {
		const last = batch.queue.endsWith("-dlq");
		for (const item of batch.messages) {
			try {
				const job = "object" in item.body ? await dashJob(item.body, env) : item.body;
				if (job) await (last ? storeOrMarkFailed : store)(job, env);
				item.ack();
			} catch (error) {
				console.error("store failed", "object" in item.body ? item.body.object.key : item.body.rawKey, error);
				item.retry({ delaySeconds: last ? 3600 : 30 });
			}
		}
	},

	async scheduled(event, env) {
		if (event.cron === DOMAINS_CRON) return learnDomains(env);
		console.log("pruned", await prune(env));
	},
} satisfies ExportedHandler<Env, Job | DashEvent>;

async function storeOrMarkFailed(job: Job, env: Env): Promise<void> {
	try {
		await store(job, env);
	} catch (error) {
		console.error("gave up, listed as failed", job.rawKey, error);
		await storeFailed(job, env);
	}
}
