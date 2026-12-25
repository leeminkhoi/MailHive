import { t } from "./i18n";

/** A filter copied from Gmail (Settings, Filters: "Matches: … Do this: …"), in the terms of our rules. */
export interface GmailFilter {
	matches: string;
	from_text: string;
	to_text: string;
	subject_text: string;
	words: string;
	has_file: boolean;
	label: string | null;
	folder: "archive" | "trash" | null;
	category: "promo" | "notice" | null;
	star: boolean;
	mark_read: boolean;
	/** Why it cannot become a rule. */
	problem: string | null;
	/** What Gmail does and we leave out. */
	left: string[];
}

type Field = "from_text" | "to_text" | "subject_text" | "words";
const FIELDS: Record<string, Field> = { from: "from_text", to: "to_text", subject: "subject_text" };
/** One of `any` must be in the field, or none of them. */
interface Need {
	field: Field | "has_file";
	any: string[];
	not?: boolean;
}
const MAX_TERMS = 50; // as in src/rules.ts

/**
 * Words side by side become one phrase, also next to OR: a b OR c = "a b" or "c". That is what people mean by them;
 * Gmail itself takes them apart. Throws what it cannot say.
 */
function parse(text: string, field: Field, apart = false): Need[] {
	// "RE: " is a word; an operator we do not know has its value right behind it.
	const token = /\s*(-)?(?:((?:from|to|subject|has)(?=:)|[a-z_]+(?=:\S)):\s*)?(?:"([^"]*)"|([({])|([^\s(){}"]+))/iy;
	const units: Need[][] = [];
	let or = false;
	let phrase = false; // the last unit is plain words the next one can join
	while (text.slice(token.lastIndex).trim()) {
		const at = token.lastIndex;
		const found = token.exec(text);
		if (!found) throw text.slice(at).trim();
		const [whole, not, operator, quoted, open, bare] = found;
		const joins = phrase;
		phrase = false;
		if (!not && !operator && (bare === "OR" || bare === "|")) { or = true; continue; }
		if (!not && !operator && bare === "AND") continue;
		const file = operator?.toLowerCase() === "has" && bare?.toLowerCase() === "attachment";
		const target = operator ? FIELDS[operator.toLowerCase()] : field;
		let unit: Need[];
		if (file) unit = [{ field: "has_file", any: [] }];
		else if (!target) throw whole.trim();
		else if (open) {
			let depth = 1;
			let end = token.lastIndex;
			for (let quote = false; end < text.length; end++) {
				const char = text[end]!;
				if (char === '"') quote = !quote;
				else if (!quote && "({".includes(char)) depth++;
				else if (!quote && ")}".includes(char) && --depth === 0) break;
			}
			unit = parse(text.slice(token.lastIndex, end), target, open === "{" || !!not);
			token.lastIndex = end + 1;
			if (open === "{" && unit.length) {
				if (unit.some((need) => need.not || need.field !== unit[0]!.field)) throw "{ }";
				unit = [{ field: unit[0]!.field, any: unit.flatMap((need) => need.any) }];
			}
		} else {
			const value = (quoted ?? bare ?? "").replace(/[,*]/g, " ").replace(/\s+/g, " ").trim();
			if (!/[\p{L}\p{N}]/u.test(value)) continue;
			const words = target === "subject_text" || target === "words";
			const plain = words && !apart && !not && bare === value; // those in { } and -( ) stay apart
			const before = units.at(-1)?.[0];
			phrase = plain;
			if (plain && joins && !operator && before?.field === target) {
				before.any.push(`${before.any.pop()!.slice(0, -1)} ${value}"`);
				continue;
			}
			unit = [{ field: target, any: [target === "from_text" || target === "to_text" ? value : `"${value}"`] }];
		}
		if (not) {
			if (unit.length !== 1 || unit[0]!.not || file) throw text.slice(at, token.lastIndex).trim();
			unit[0]!.not = true;
		}
		const last = units.at(-1);
		if (or && last) {
			if (last.length !== 1 || unit.length !== 1 || last[0]!.field !== unit[0]!.field || last[0]!.not || unit[0]!.not) throw "OR";
			last[0]!.any.push(...unit[0]!.any);
		} else units.push(unit);
		or = false;
	}
	return units.flat();
}

/** All needs of a field as "a + b, a + c, -d". */
function write(needs: Need[], field: Field): string {
	let ways: string[][] = [[]];
	for (const { any } of needs.filter((need) => need.field === field && !need.not)) {
		ways = ways.flatMap((way) => any.map((value) => [...way, value]));
		if (ways.flat().length > MAX_TERMS) throw t("quá nhiều từ");
	}
	const never = needs.filter((need) => need.field === field && need.not).flatMap((need) => need.any.map((value) => `-${value}`));
	return [...ways.map((way) => way.join(" + ")), ...never].filter(Boolean).join(", ");
}

export function readGmail(pasted: string): GmailFilter[] {
	const text = pasted.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
	return [...text.matchAll(/Matches:([\s\S]*?)Do this:([\s\S]*?)(?=Matches:|$)/gi)].map(([, given = "", todo = ""]) => {
		const matches = given.replace(/\s+/g, " ").trim();
		const filter: GmailFilter = {
			matches, from_text: "", to_text: "", subject_text: "", words: "", has_file: false,
			label: /Apply label "([^"]+)"/i.exec(todo)?.[1]?.trim() ?? null,
			folder: /Delete it/i.test(todo) ? "trash" : /Skip Inbox/i.test(todo) ? "archive" : null,
			category: /Categorize as Promotions/i.test(todo) ? "promo" : /Categorize as Updates/i.test(todo) ? "notice" : null,
			star: /Star it/i.test(todo),
			mark_read: /Mark as read/i.test(todo),
			problem: null,
			left: [/Forward to [^\s,]+/i, /Never send it to Spam/i, /(?:Always|Never) mark it as important/i, /Categorize as (?:Primary|Social|Forums|Personal)/i].flatMap((what) => what.exec(todo)?.[0] ?? []),
		};
		try {
			const needs = parse(matches, "words");
			for (const field of ["from_text", "to_text", "subject_text", "words"] as const) filter[field] = write(needs, field);
			filter.has_file = needs.some((need) => need.field === "has_file");
			if (!needs.some((need) => !need.not)) filter.problem = needs.length ? t("Chỉ có phần loại trừ nên sẽ bắt gần như mọi thư.") : t("Không có điều kiện nào.");
			else if (!filter.label && !filter.folder && !filter.category && !filter.star && !filter.mark_read) filter.problem = t("Không có việc nào làm được ở đây.");
			else if ((filter.label?.length ?? 0) > 60) filter.problem = t("Tên nhãn dài hơn 60 ký tự.");
		} catch (what) {
			filter.problem = t("Chưa hỗ trợ phần “{0}”.", String(what));
		}
		return filter;
	});
}
