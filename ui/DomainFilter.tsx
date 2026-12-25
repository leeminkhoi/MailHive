import { useState } from "react";
import { CaretDownIcon, GlobeIcon } from "@phosphor-icons/react";
import { domainStyle } from "./domainStyle";
import { t } from "./i18n";
import { touch } from "./phone";
import { go, mailPath, type Route } from "./router";
import { useShell, useShortcuts } from "./shell";

export function DomainFilter({ route }: { route: Route }) {
	const [open, setOpen] = useState(false);
	const picked = route.domain.split(",").filter(Boolean);
	useShortcuts({ d: () => setOpen(true) });
	return (
		<div className="domain-filter" onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); e.currentTarget.querySelector("button")!.focus(); } }}>
			<button className={picked.length ? "on" : ""} style={picked.length === 1 ? domainStyle(picked[0]!) : undefined} title={picked.join(", ") || t("Lọc theo domain")} aria-expanded={open} onClick={() => setOpen(!open)}>
				<GlobeIcon size={15} />
				<span>{picked.length > 1 ? t("{0} domain", picked.length) : picked[0] ?? t("Tất cả domain")}</span>
				<CaretDownIcon size={11} />
			</button>
			{open && <DomainList before={picked} onDone={(domains) => { setOpen(false); go(mailPath({ ...route, id: null, domain: domains.join(",") })); }} />}
		</div>
	);
}

/** The name shows only that domain; the boxes put several together, applied on closing. */
function DomainList({ before, onDone }: { before: string[]; onDone: (domains: string[]) => void }) {
	const { domains } = useShell();
	const [find, setFind] = useState("");
	const [picked, setPicked] = useState(before);
	// Chosen ones and those with unread mail first, by what was chosen on opening: nothing moves on a tick.
	const chosen = (domain: string) => Number(before.includes(domain));
	const shown = domains
		.filter((d) => d.domain.includes(find.trim().toLowerCase()))
		.sort((a, b) => chosen(b.domain) - chosen(a.domain) || b.unread - a.unread || a.domain.localeCompare(b.domain));
	return (
		<>
			<button className="outside" aria-hidden="true" tabIndex={-1} onClick={() => onDone(picked)} />
			<div className="domain-list" role="group" aria-label={t("Lọc theo domain")}>
				<form onSubmit={(e) => { e.preventDefault(); if (find.trim() && shown[0]) onDone([shown[0].domain]); }}>
					<input type="search" autoFocus={!touch} aria-label={t("Tìm domain")} placeholder={t("Tìm domain")} value={find} onChange={(e) => setFind(e.target.value)} />
				</form>
				{shown.length === 0 && <p>{find.trim() ? t("Không có domain nào có thư khớp “{0}”.", find.trim()) : t("Chưa domain nào có thư.")}</p>}
				<ul>
					{shown.map(({ domain, unread, total }) => (
						<li key={domain} style={domainStyle(domain)}>
							<label title={t("Xem cùng domain khác")}><input type="checkbox" aria-label={t("Xem cùng {0}", domain)} checked={picked.includes(domain)} onChange={(e) => setPicked(e.target.checked ? [...picked, domain] : picked.filter((d) => d !== domain))} /></label>
							<button className={unread ? "has-unread" : ""} title={t("Chỉ xem {0}", domain)} onClick={() => onDone([domain])}>
								<i className="dot" />
								<span>{domain}</span>
								<small>{unread ? t("{0} mới, ", unread) : ""}{t("{0} thư", total)}</small>
							</button>
						</li>
					))}
				</ul>
				<div className="actions">
					{picked.length > 0 && <button onClick={() => onDone([])}>{t("Tất cả domain")}</button>}
					<button className="primary" onClick={() => onDone(picked)}>{picked.length > 1 ? t("Xem {0} domain", picked.length) : t("Xong")}</button>
				</div>
			</div>
		</>
	);
}
