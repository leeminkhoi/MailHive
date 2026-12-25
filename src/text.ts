// Mail text comes from strangers and may be 1 MB: everything here reads it once, front to back.

const SKIPPED = ["style", "script", "title"];
export const BLOCKS = /^(?:address|article|blockquote|br|dd|div|dl|dt|footer|h[1-6]|header|hr|li|ol|p|pre|section|table|td|th|tr|ul)$/;

/** Calls text() and tag() for each piece of the HTML; the content of `skipped` elements and comments is left out. */
function walk(html: string, skipped: string[], text: (value: string) => void, tag: (name: string, raw: string) => void): void {
	const lower = html.toLowerCase();
	let at = 0;
	for (;;) {
		const open = html.indexOf("<", at);
		if (open < 0) return text(html.slice(at));
		text(html.slice(at, open));
		if (html.startsWith("<!--", open)) {
			const end = html.indexOf("-->", open);
			if (end < 0) return;
			at = end + 3;
			continue;
		}
		const name = /^<\/?([a-z][a-z0-9]*|!doctype)/.exec(lower.slice(open, open + 24))?.[1];
		if (!name) {
			text("<");
			at = open + 1;
			continue;
		}
		const close = html.indexOf(">", open);
		if (close < 0) return;
		tag(name, html.slice(open, close + 1));
		at = close + 1;
		if (skipped.includes(name) && html[open + 1] !== "/") {
			const end = lower.indexOf(`</${name}`, at);
			if (end < 0) return;
			at = end;
		}
	}
}

// &nbsp; to &yuml; are the characters 160 to 255, in this order.
const LATIN1 =
	"nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(" ");
const ENTITIES = new Map<string, string>([
	...LATIN1.map((name, i) => [name, String.fromCharCode(160 + i)] as const),
	["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"], ["ndash", "–"], ["mdash", "—"], ["lsquo", "‘"], ["rsquo", "’"],
	["ldquo", "“"], ["rdquo", "”"], ["bull", "•"], ["hellip", "…"], ["euro", "€"], ["trade", "™"], ["zwnj", ""], ["zwj", ""],
]);

export function decode(text: string): string {
	return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z\d]{2,8}));/gi, (whole, decimal, hex, name) => {
		if (name) return ENTITIES.get(name) ?? whole;
		const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
	});
}

export function htmlToText(html: string): string {
	const parts: string[] = [];
	walk(html, SKIPPED, (value) => parts.push(value.replace(/\s+/g, " ")), (name) => void (BLOCKS.test(name) && parts.push("\n")));
	return decode(parts.join("")).split("\n").map((line) => line.replace(/[\s\u200b\u034f\u00ad]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** A mail's HTML made fit to stand inside another mail. A reply leaves out its styles and its inline images. */
export function embed(html: string, forReply: boolean): string {
	const parts: string[] = [];
	walk(html, forReply ? SKIPPED : ["script", "title"], (value) => parts.push(value), (name, raw) => {
		if (/^(?:!doctype|html|head|body|meta|base|link|title|script)$/.test(name)) return;
		if (forReply && (name === "style" || (name === "img" && /cid:/i.test(raw)))) return;
		parts.push(raw);
	});
	return parts.join("");
}

/** Quotes are left alone: only for text between tags, never inside an attribute. */
export const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Lower case without accents, for searching. */
export const searchable = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "").replace(/đ/gi, "d").toLowerCase();

/** "Re: Fwd: Đơn hàng" → "don hang": the same for every mail of a conversation. */
export const subjectKey = (subject: string | null | undefined) => searchable(subject ?? "").replace(/^(?:\s*(?:re|fw|fwd|tr|aw|sv|vs)\s*:)+/, "").trim();

/** The <message-id>s of a header. */
export const messageIds = (header: string | null | undefined): string[] => (header ?? "").match(/<[^<>\s]{1,900}>/g) ?? [];

const ADDRESS = /^[^\s@,;<>"()]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
export const isAddress = (value: string) => value.length <= 254 && ADDRESS.test(value);

/** Addresses typed by a person: "a@x.com, Ann <b@x.com>". What is not an address ends up in `bad`. */
export function parseAddresses(list: string): { good: string[]; bad: string[] } {
	const good = new Set<string>();
	const bad: string[] = [];
	for (const part of list.split(/[,;\n]/)) {
		const value = (/<([^<>]*)>\s*$/.exec(part)?.[1] ?? part).trim().toLowerCase();
		if (value) isAddress(value) ? good.add(value) : bad.push(part.trim());
	}
	return { good: [...good], bad };
}

/** "a.com,b.com" as JSON, for `domain IN (SELECT value FROM json_each(?))`: any number of them is one bound value. */
export const domainList = (domains: string) => JSON.stringify(domains.toLowerCase().split(","));
