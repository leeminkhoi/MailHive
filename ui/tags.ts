/** mail.shop.com and shop.com are one company, shop.co.uk is not co.uk. */
export function baseDomain(address: string): string {
	const parts = address.slice(address.lastIndexOf("@") + 1).split(".");
	return parts.slice(parts.length > 2 && parts.at(-1)!.length === 2 && /^(?:com?|net|org|gov|edu|ac)$/.test(parts.at(-2)!) ? -3 : -2).join(".");
}

/** What fits the letters typed: whole domains first, then addresses; the most frequent first. */
export function suggest(known: { address: string; count: number }[], typed: string): { text: string; count: number; domain: boolean }[] {
	const domains = [...Map.groupBy(known, (one) => baseDomain(one.address))].map(([text, all]) => ({ text, count: all.reduce((sum, one) => sum + one.count, 0), domain: true }));
	const addresses = known.map(({ address, count }) => ({ text: address, count, domain: false }));
	const best = (list: typeof domains, most: number) => list.filter((one) => one.text.includes(typed)).sort((a, b) => b.count - a.count).slice(0, most);
	return [...best(domains, 4), ...best(addresses, 6)];
}

/** Tags of a rule's text; a comma inside quotes does not part them. */
export const tagsOf = (value: string) => (value.match(/(?:"[^"]*"|[^,])+/g) ?? []).map((tag) => tag.trim()).filter(Boolean);

/** Words of a subject or text: a quote that is not closed would take the next tags with it. */
export const wordTag = (typed: string) => (openQuote(typed) ? typed.replaceAll('"', "") : typed).trim();
export const openQuote = (typed: string) => typed.split(/["“”]/).length % 2 === 0;

/** The words of a subject that the next mail of its kind has too, as one tag: "Order #123 has shipped" → Order + has shipped. */
export const subjectLike = (subject: string) => subject.replace(/^(?:\s*(?:re|fw|fwd|tr|aw|sv|vs)\s*:)+/i, "").split(/\S*\d\S*|[,"“”]|\s[+-]+/)
	.map((part) => part.replace(/^[\s+-]+/, "").trim()).filter((part) => /\p{L}{2}/u.test(part)).join(" + ");

/** A domain is kept in quotes: whole, so ups.com is not groups.com. */
export function tag(typed: string): string {
	const [, not, text] = /^(-?)(.*)$/.exec(typed.trim())!;
	return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(text!) ? `${not}"${text}"` : typed.trim();
}
