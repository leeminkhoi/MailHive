import { type DragEvent, Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { ArchiveIcon, DotsThreeIcon, FileIcon, PaperPlaneTiltIcon, PencilSimpleIcon, PlusIcon, StarIcon, TrashIcon, TrayIcon, WarningOctagonIcon } from "@phosphor-icons/react";
import { api } from "./api";
import { CONFIG } from "./config";
import { COLOURS, domainStyle } from "./domainStyle";
import { t } from "./i18n";
import { go, mailPath, type Route, rulesPath } from "./router";
import { dragged, placeName, useShell } from "./shell";
import { ClearItems, KindIcon, LabelIcon, newKind, newLabel } from "./Sort";
import { ApiError, type DomainCount, type Folders, type Kind, type Label } from "./types";

const SYSTEM: [string, ReactNode][] = [
	["inbox", <TrayIcon size={18} />],
	["starred", <StarIcon size={18} />],
	["sent", <PaperPlaneTiltIcon size={18} />],
	["drafts", <FileIcon size={18} />],
	["archive", <ArchiveIcon size={18} />],
	["spam", <WarningOctagonIcon size={18} />],
	["trash", <TrashIcon size={18} />],
];

type Dragged = NonNullable<typeof dragged.current>;
/** Makes an entry a place to drop mail on. */
const dropHere = (run: (mail: Dragged) => void) => ({
	onDragOver: (e: DragEvent<HTMLElement>) => { if (dragged.current) { e.preventDefault(); e.currentTarget.classList.add("over"); } },
	onDragLeave: (e: DragEvent<HTMLElement>) => e.currentTarget.classList.remove("over"),
	onDrop: (e: DragEvent<HTMLElement>) => { e.preventDefault(); e.currentTarget.classList.remove("over"); if (dragged.current) run(dragged.current); },
});

export function Sidebar({ route, domains, allDomains, counts, onChosen }: { route: Route; domains: DomainCount[]; allDomains: DomainCount[]; counts: Folders; onChosen: () => void }) {
	const shell = useShell();
	const { me, ask, notify, refresh, compose } = shell;
	const [find, setFind] = useState("");
	const mail = route.page === "mail";
	const shown = domains.filter((d) => d.domain.includes(find.trim().toLowerCase()));
	const unread = domains.reduce((sum, d) => sum + d.unread, 0);

	async function removeLabel({ id, name }: Label) {
		if ((await ask({ title: t("Xoá nhãn “{0}”?", name), text: t("Nhãn mất khỏi mọi thư, thư vẫn còn. Thư không nằm ở Hộp thư đến thì tìm trong Lưu trữ."), action: t("Xoá nhãn"), danger: true })) === null) return;
		api.deleteLabel(id).then(() => { if (route.label === id) go(mailPath({ domain: route.domain })); refresh(); }, () => notify(t("Chưa xoá được nhãn. Thử lại.")));
	}
	async function renameKind({ key, name }: Kind) {
		const next = await ask({ title: t("Đổi tên nhóm"), action: t("Lưu tên"), input: name });
		if (next) api.renameKind(key, next).then(refresh, (e) => notify(e instanceof ApiError && e.status === 409 ? t("Đã có nhóm tên này.") : t("Chưa lưu được nhóm. Thử lại.")));
	}
	async function removeKind({ key, name }: Kind) {
		if ((await ask({ title: t("Xoá nhóm “{0}”?", name), text: t("Thư trong nhóm vẫn ở Hộp thư đến nhưng không còn thuộc nhóm nào. Người gửi đã lưu vào nhóm này cũng bị quên."), action: t("Xoá nhóm"), danger: true })) === null) return;
		api.deleteKind(key).then(() => { if (route.category === key) go(mailPath({ domain: route.domain })); refresh(); }, () => notify(t("Chưa xoá được nhóm. Thử lại.")));
	}
	const saveLabel = (label: Label) => api.saveLabel(label).then(refresh, (e) => notify(e instanceof ApiError && e.status === 409 ? t("Đã có nhãn tên này.") : t("Chưa lưu được nhãn. Thử lại.")));
	const link = (id: string, icon: ReactNode, count = 0) => (
		<button className="nav" {...(!["starred", "sent", "drafts"].includes(id) && dropHere((dropped) => dropped.move(id)))} aria-current={mail && !route.q && !route.category && route.folder === id ? "page" : undefined} onClick={() => go(mailPath({ folder: id, domain: id === "drafts" ? "" : route.domain }))}>
			{icon}
			<span>{placeName(id, counts.labels)}</span>
			{count > 0 && <span className="count">{count}</span>}
		</button>
	);
	const pick = (domain: string) => go(mailPath({ ...(mail && route.folder !== "drafts" && { folder: route.folder, category: route.category, filter: route.filter, q: route.q }), domain }));

	return (
		<aside className="sidebar" onClick={(e) => { if ((e.target as Element).closest(".nav, .compose")) onChosen(); }}>
			<Sections route={route} domains={allDomains} />
			{me.canSend && <button className="primary compose" onClick={() => compose({ mode: "new", domain: route.domain })}><PencilSimpleIcon size={17} />{t("Soạn thư")}</button>}
			<nav className="scroll" aria-label={t("Hộp thư")}>
				<div>{SYSTEM.filter(([id]) => id !== "drafts" || me.canSend).map(([id, icon]) => <Fragment key={id}><div className={id === "inbox" ? "stick" : undefined}>{link(id, icon, id === "drafts" ? counts.drafts : id === "inbox" || id === "spam" ? counts.unread[id] : 0)}</div>
					{id === "inbox" && counts.kinds.map((kind) => (
						<div key={kind.key} className="with-menu">
							<button className="nav sub" {...dropHere((dropped) => dropped.categorise(kind.key))} aria-current={mail && !route.q && route.folder === "inbox" && route.category === kind.key ? "page" : undefined} onClick={() => go(mailPath({ category: kind.key, domain: route.domain }))}>
								<KindIcon of={kind.key} size={16} />
								<span>{kind.name}</span>
								{!!counts.categories[kind.key] && <span className="count">{counts.categories[kind.key]}</span>}
							</button>
							<Menu label={t("Tuỳ chọn nhóm {0}", kind.name)} icon={<DotsThreeIcon size={18} weight="bold" />}>
								<ClearItems kind={kind} route={route} />
								{me.role === "admin" && <button className="apart" onClick={() => renameKind(kind)}><PencilSimpleIcon size={16} />{t("Đổi tên")}</button>}
								{me.role === "admin" && <button onClick={() => removeKind(kind)}><TrashIcon size={16} />{t("Xoá nhóm")}</button>}
							</Menu>
						</div>
					))}
					{id === "inbox" && <button className="nav sub soft" onClick={() => newKind(shell)}><PlusIcon size={16} /><span>{t("Thêm nhóm")}</span></button>}
				</Fragment>)}</div>
				<div><div className="section stick"><h2>{t("Nhãn")}</h2><button className="icon" aria-label={t("Thêm nhãn")} title={t("Thêm nhãn")} onClick={() => newLabel(shell)}><PlusIcon size={16} /></button></div>
				{counts.labels.map((label) => (
					<div key={label.id} className="with-menu">
						{link(`label-${label.id}`, <LabelIcon color={label.color} size={18} />, label.unread)}
						{me.role === "admin" && (
							<Menu label={t("Tuỳ chọn nhãn {0}", label.name)} icon={<DotsThreeIcon size={18} weight="bold" />}>
								<div className="swatches">{COLOURS.map((color, i) => <button key={color} aria-label={t("Màu {0}", i + 1)} aria-pressed={color === label.color} style={{ background: color }} onClick={() => saveLabel({ ...label, color })} />)}</div>
								<button onClick={() => ask({ title: t("Đổi tên nhãn"), action: t("Lưu tên"), input: label.name }).then((name) => { if (name) saveLabel({ ...label, name }); })}><PencilSimpleIcon size={16} />{t("Đổi tên")}</button>
								<button onClick={() => removeLabel(label)}><TrashIcon size={16} />{t("Xoá nhãn")}</button>
							</Menu>
						)}
					</div>
				))}</div>
				<div><div className="stick"><div className="section"><h2>Domain</h2></div>
				{domains.length > 8 && <input type="search" className="find" aria-label={t("Tìm domain")} placeholder={t("Tìm domain")} value={find} onChange={(e) => setFind(e.target.value)} />}</div>
				<button className="nav" aria-pressed={mail && !route.domain} onClick={() => pick("")}><i className="dot every" /><span>{t("Tất cả domain")}</span>{unread > 0 && <span className="count">{unread}</span>}</button>
				{shown.map((d) => (
					<button key={d.domain} className="nav" title={d.domain} aria-pressed={mail && route.domain.split(",").includes(d.domain)} onClick={() => pick(d.domain)}>
						<i className="dot" style={domainStyle(d.domain)} />
						<span>{d.domain}</span>
						{d.unread > 0 && <span className="count">{d.unread}</span>}
					</button>
				))}</div>
			</nav>
		</aside>
	);
}

/** Our mail or that of the other Worker; on the rules, the rules of either. Nothing without a second section. */
export function Sections({ route, domains }: { route: Route; domains: DomainCount[] }) {
	if (!CONFIG.section) return null;
	const isNew = (dash: boolean) => domains.reduce((sum, d) => sum + (!!d.dash === dash ? d.unread : 0), 0);
	return (
		<div className="sections" role="group" aria-label={t("Nguồn thư")}>
			{([[false, CONFIG.app], [true, CONFIG.section]] as const).map(([dash, name]) => (
				<button key={name} aria-pressed={(route.page === "mail" || route.page === "rules") && route.dash === dash} onClick={() => go(route.page === "rules" ? rulesPath({}, dash) : mailPath({ dash }))}>{name}{isNew(dash) > 0 && <span className="count">{isNew(dash)}</span>}</button>
			))}
		</div>
	);
}

/**
 * A button with a list of actions; closes on a choice, Escape or a click elsewhere. Safari gives a clicked button no focus:
 * without preventDefault the blur closes the list before the click arrives.
 */
export function Menu({ label, icon, className = "icon", children }: { label: string; icon: ReactNode; className?: string; children: ReactNode }) {
	const [open, setOpen] = useState(false);
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		const outside = (e: PointerEvent) => { if (!box.current!.contains(e.target as Node)) setOpen(false); }; // a tap beside it takes no focus away on iOS
		document.addEventListener("pointerdown", outside);
		return () => document.removeEventListener("pointerdown", outside);
	}, [open]);
	return (
		<div ref={box} className="menu" onMouseDown={(e) => e.preventDefault()} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)} onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); e.currentTarget.querySelector("button")!.focus(); } }}>
			<button className={className} aria-label={label} title={label} aria-expanded={open} onClick={(e) => { e.currentTarget.focus(); setOpen(!open); }}>{icon}</button>
			{open && <div className="menu-list" onClick={() => setOpen(false)}>{children}</div>}
		</div>
	);
}
