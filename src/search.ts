import { searchable, subjectKey } from "./text";

/**
 * from: to: subject: is:unread|read|starred has:attachment before:2026-01-31 after:2026-01-01, "quotes" for spaces.
 * The rest is one phrase, looked for in subject, addresses, sender name and text.
 */
export function searchSql(q: string): { sql: string[]; values: string[] } {
	const sql: string[] = [];
	const values: string[] = [];
	// instr, not LIKE: D1 refuses LIKE patterns over 50 bytes.
	const contains = (column: string, value: string) => {
		sql.push(`instr(${column}, ?) > 0`);
		values.push(value);
	};
	let used = 0;
	const rest = q.slice(0, 500).replace(/(?:^|\s)(from|to|subject|is|has|before|after):(?:"([^"]*)"|(\S+))/gi, (whole, name: string, quoted?: string, plain?: string) => {
		const value = (quoted ?? plain ?? "").trim();
		if (!value || used++ >= 20) return whole;
		switch (name.toLowerCase()) {
			case "from":
				contains("from_key", searchable(value));
				return " ";
			case "to":
				contains("lower(to_address || ' ' || coalesce(to_list, '') || ' ' || coalesce(cc_list, ''))", value.toLowerCase());
				return " ";
			case "subject":
				contains("subject_key", subjectKey(value));
				return " ";
			case "is": {
				const condition = { unread: "read = 0", read: "read = 1", starred: "starred = 1" }[value.toLowerCase()];
				if (!condition) return whole;
				sql.push(condition);
				return " ";
			}
			case "has":
				if (!/^(attachment|file)s?$/i.test(value)) return whole;
				sql.push("attachments <> '[]'");
				return " ";
			default:
				if (!/^\d{4}-\d\d-\d\d$/.test(value)) return whole;
				sql.push(`received_at ${name.toLowerCase() === "before" ? "<" : ">="} ?`);
				values.push(value);
				return " ";
		}
	});
	const phrase = searchable(rest.replace(/\s+/g, " ").trim().replace(/^"(.*)"$/, "$1"));
	if (phrase) contains("search_text", phrase);
	return { sql, values };
}
