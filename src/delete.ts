import type { StoredAttachment } from "./inbound";

const R2_DELETE_MAX = 1000;
export const DELETE_BATCH = 100; // D1 takes at most 100 bound values per query

async function deleteFiles(env: Env, keys: string[]): Promise<void> {
	for (let i = 0; i < keys.length; i += R2_DELETE_MAX) await env.MAIL.delete(keys.slice(i, i + R2_DELETE_MAX));
}

const fileKeys = (attachments: string) => (JSON.parse(attachments) as StoredAttachment[]).map((file) => file.key);

/** Deletes up to 100 mails matching a condition for good. R2 files first, so a failure leaves the rows to try again. */
export async function deleteEmails(env: Env, where: string, ...values: (string | number)[]): Promise<number> {
	const { results } = await env.DB.prepare(`SELECT id, raw_key, attachments FROM emails WHERE ${where} ORDER BY received_at LIMIT ${DELETE_BATCH}`)
		.bind(...values)
		.all<{ id: number; raw_key: string; attachments: string }>();
	if (results.length === 0) return 0;
	await deleteFiles(env, results.flatMap((row) => [row.raw_key, ...fileKeys(row.attachments)]));
	await env.DB.prepare("DELETE FROM emails WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(results.map((row) => row.id))).run();
	return results.length;
}

export async function deleteDrafts(env: Env, where: string, ...values: (string | number)[]): Promise<number> {
	const { results } = await env.DB.prepare(`SELECT id, attachments FROM drafts WHERE ${where}`).bind(...values).all<{ id: string; attachments: string }>();
	if (results.length === 0) return 0;
	await deleteFiles(env, results.flatMap((row) => fileKeys(row.attachments)));
	await env.DB.prepare("DELETE FROM drafts WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(results.map((row) => row.id))).run();
	return results.length;
}
