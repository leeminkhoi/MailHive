import { type KeyboardEvent, useEffect, useState } from "react";
import { XIcon } from "@phosphor-icons/react";
import { api } from "./api";
import { locale, t } from "./i18n";
import { openQuote, suggest, tag, tagsOf, wordTag } from "./tags";

/** A condition of a rule as tags: type, Enter. Senders and recipients the mail knows are offered while typing. */
export function AddressTags({ side, label, hint, value, onChange }: { side: "from" | "to" | "subject" | "words"; label: string; hint: string; value: string; onChange: (value: string) => void }) {
	const id = `rule-${side}`;
	const address = side === "from" || side === "to";
	const [known, setKnown] = useState<{ address: string; count: number }[]>([]);
	const [typed, setTyped] = useState("");
	const [at, setAt] = useState(-1);
	useEffect(() => { if (address) api.ruleAddresses(side).then(setKnown, () => {}); }, []); // without them it only offers nothing
	const tags = tagsOf(value);
	const not = typed.trim().startsWith("-") ? "-" : "";
	const term = typed.replace(/^\s*-|["“”]/g, "").trim().toLowerCase();
	const offers = term ? suggest(known, term).filter((offer) => !tags.includes(tag(not + offer.text))) : [];

	const write = (text: string) => { setTyped(text); setAt(-1); };
	const add = (typed: string) => {
		const text = typed.replace(/[“”]/g, '"');
		const more = address ? text.split(/[;\n\t]/).flatMap(tagsOf).map(tag) : text.split(/[\n\t]/).flatMap((line) => tagsOf(wordTag(line)));
		if (more.length) onChange([...new Set([...tags, ...more])].join(", "));
		write("");
	};
	const keys = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Enter" || (e.key === "," && !openQuote(typed)) || (e.key === ";" && address)) {
			e.preventDefault(); // Enter does not save the rule yet
			add(at >= 0 ? not + offers[at]!.text : typed);
		} else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			setAt(Math.max(-1, Math.min(offers.length - 1, at + (e.key === "ArrowDown" ? 1 : -1))));
		} else if (e.key === "Backspace" && !typed && tags.length) onChange(tags.slice(0, -1).join(", "));
		else if (e.key === "Escape" && typed) { e.stopPropagation(); write(""); }
	};
	return (
		<div className="address-tags">
			<label htmlFor={id}>{label}</label>
			<div className="chips" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); document.getElementById(id)!.focus(); } }}>
				{tags.map((text) => (
					<span key={text} className={`chip ${text.startsWith("-") ? "not" : ""}`}>{(address ? text.replaceAll('"', "") : text.replace(/^(-?)"([^"]*\s[^"]*)"$/, "$1$2")).replace(/^-/, t("trừ "))}
						<button type="button" aria-label={t("Bỏ {0}", text)} onClick={() => onChange(tags.filter((other) => other !== text).join(", "))}><XIcon size={12} /></button>
					</span>
				))}
				<input id={id} role="combobox" aria-expanded={offers.length > 0} aria-controls={`${id}-offers`} aria-activedescendant={at >= 0 ? `${id}-${at}` : undefined} autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder={tags.length ? "" : hint} value={typed} onChange={(e) => write(e.target.value)} onKeyDown={keys} onBlur={() => add(typed)}
					onPaste={(e) => { const pasted = e.clipboardData.getData("text"); if ((address ? /[,;\n]/ : /[,\n]/).test(pasted)) { e.preventDefault(); add(typed + pasted); } }} />
			</div>
			{offers.length > 0 && (
				<ul id={`${id}-offers`} role="listbox" aria-label={t("Gợi ý")}>
					{offers.map((offer, i) => (
						<li key={offer.text} id={`${id}-${i}`} role="option" aria-selected={i === at} onMouseDown={(e) => { e.preventDefault(); add(not + offer.text); }}>
							<span>{offer.text}</span><small>{offer.domain ? t("cả domain, ") : ""}{t("{0} thư", offer.count.toLocaleString(locale))}</small>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
