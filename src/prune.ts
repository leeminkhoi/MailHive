import { deleteDrafts, deleteEmails } from "./delete";

/** Deletes mail and untouched drafts older than RETENTION_DAYS, and ended sessions. */
export async function prune(env: Env, now = Date.now()): Promise<number> {
	const days = Number(env.RETENTION_DAYS);
	if (!(days >= 1)) throw new Error("RETENTION_DAYS must be 1 or more");
	const before = new Date(now - days * 86_400_000).toISOString();

	await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(new Date(now).toISOString()).run();
	await deleteDrafts(env, "updated_at < ?", before);

	let deleted = 0;
	for (;;) {
		const count = await deleteEmails(env, "received_at < ?", before);
		if (count === 0) break;
		deleted += count;
	}
	await env.DB.prepare("DELETE FROM thread_labels WHERE NOT EXISTS (SELECT 1 FROM emails WHERE emails.thread_id = thread_labels.thread_id)").run();
	return deleted;
}
