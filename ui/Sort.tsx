import { type FormEvent, useState } from "react";
import { ArchiveIcon, BellIcon, BroomIcon, CheckIcon, type Icon, MegaphoneIcon, PackageIcon, PlusIcon, ReceiptIcon, StackIcon, TagIcon, UserIcon, XIcon } from "@phosphor-icons/react";
import { api } from "./api";
import { COLOURS } from "./domainStyle";
import { locale, t } from "./i18n";
import { go, mailPath, type Route, rulesPath } from "./router";
import { type Shell, useShell } from "./shell";
import { Menu } from "./Sidebar";
import { touch } from "./phone";
import { ApiError, type Kind, type Label } from "./types";

const ICONS: Record<string, Icon> = { person: UserIcon, order: PackageIcon, finance: ReceiptIcon, notice: BellIcon, promo: MegaphoneIcon };
export function KindIcon({ of, size }: { of: string; size: number }) {
	const Shown = ICONS[of] ?? StackIcon;
	return <Shown size={size} />;
}

export const LabelIcon = ({ color, size = 16 }: { color: string; size?: number }) => <TagIcon size={size} weight="fill" className="mark" style={{ "--slot": color } as React.CSSProperties} />;

export const FILTERS: Record<string, string> = { unread: t("Chưa đọc"), unanswered: t("Chưa trả lời"), starred: t("Có sao"), files: t("Có tệp") };

export async function newLabel({ ask, notify, refresh, labels }: Shell): Promise<Label | null> {
	const name = await ask({ title: t("Thêm nhãn"), action: t("Thêm nhãn"), input: "" });
	if (!name) return null;
	try {
		const label = await api.addLabel(name, COLOURS[labels.length % COLOURS.length]!);
		refresh();
		return label;
	} catch (e) {
		notify(e instanceof ApiError && e.status === 409 ? t("Đã có nhãn tên này.") : t("Chưa thêm được nhãn. Thử lại."));
		return null;
	}
}

export async function newKind({ ask, notify, refresh }: Shell): Promise<Kind | null> {
	const name = await ask({ title: t("Thêm nhóm phân loại"), action: t("Thêm nhóm"), input: "" });
	if (!name) return null;
	try {
		const kind = await api.addKind(name);
		refresh();
		return kind;
	} catch (e) {
		notify(e instanceof ApiError && e.status === 409 ? t("Đã có nhóm tên này.") : t("Chưa thêm được nhóm. Thử lại."));
		return null;
	}
}

export function LabelMenu({ has, onSet }: { has: (id: number) => boolean; onSet: (id: number, on: boolean) => void }) {
	const shell = useShell();
	return (
		<Menu label={t("Gắn nhãn")} icon={<TagIcon size={17} />}>
			{shell.labels.map((label) => (
				<button key={label.id} aria-pressed={has(label.id)} onClick={() => onSet(label.id, !has(label.id))}>
					<LabelIcon color={label.color} />
					<span className="grow">{label.name}</span>
					{has(label.id) && <CheckIcon size={15} />}
				</button>
			))}
			<button onClick={() => newLabel(shell).then((label) => label && onSet(label.id, true))}><PlusIcon size={15} />{t("Nhãn mới")}</button>
		</Menu>
	);
}

export function LabelChips({ ids, onRemove }: { ids: number[]; onRemove?: (id: number) => void }) {
	const { labels } = useShell();
	return labels.filter((label) => ids.includes(label.id)).map((label) => (
		<span key={label.id} className="label" style={{ "--slot": label.color } as React.CSSProperties}>
			<span>{label.name}</span>
			{onRemove && <button aria-label={t("Bỏ nhãn {0}", label.name)} title={t("Bỏ nhãn")} onClick={() => onRemove(label.id)}><XIcon size={12} /></button>}
		</span>
	));
}

/** For a Menu. current: the category of the mail, null = none; left out for several mails. */
export function KindItems({ current, onPick }: { current?: string | null; onPick: (kind: Kind | null) => void }) {
	const shell = useShell();
	return (
		<>
			{shell.kinds.map((kind) => (
				<button key={kind.key} aria-pressed={current === kind.key} onClick={() => current !== kind.key && onPick(kind)}>
					<KindIcon of={kind.key} size={16} />
					<span className="grow">{kind.name}</span>
					{current === kind.key && <CheckIcon size={15} />}
				</button>
			))}
			<button onClick={() => newKind(shell).then((kind) => kind && onPick(kind))}><PlusIcon size={16} />{t("Nhóm mới")}</button>
			{current !== null && <button onClick={() => onPick(null)}><XIcon size={16} />{t("Bỏ khỏi nhóm")}</button>}
		</>
	);
}

/** For a Menu: empties the category, of the domains shown, out of the inbox. */
export function ClearItems({ kind, route }: { kind: Kind; route: Route }) {
	const { ask, notify, refresh } = useShell();
	async function clear(to: "trash" | "archive") {
		const what = { category: kind.key, dash: route.dash, domain: route.domain };
		const place = to === "trash" ? t("Thùng rác") : t("Lưu trữ");
		const ids: number[] = [];
		const changed = () => { refresh(); dispatchEvent(new Event("mail-moved")); };
		const done = () => { if (route.id) go(mailPath({ ...route, id: null })); changed(); };
		try {
			const { count } = await api.countKind(what);
			if (!count) return notify(t("Nhóm {0} không có thư nào trong Hộp thư đến.", kind.name));
			const where = route.domain.replaceAll(",", ", ") || t("tất cả domain{0}", route.dash ? t(" ở mục {section}") : "");
			const text = t("Mọi thư nhóm này trong Hộp thư đến của {0}, kể cả thư chưa đọc và có sao.{1}{2}", where, to === "trash" ? t(" Lấy lại được từ Thùng rác tới khi hệ thống dọn, {days} ngày sau ngày nhận.") : "", route.dash ? t(" Thư trên {section} vẫn còn.") : "");
			if ((await ask({ title: t("Chuyển {0} thư {1} vào {2}?", count.toLocaleString(locale), kind.name, place), text, action: t("Chuyển vào {0}", place), danger: to === "trash" })) === null) return;
			for (;;) {
				const moved = (await api.clearKind({ ...what, to })).ids;
				if (!moved.length) break;
				ids.push(...moved);
			}
			done();
			notify(t("Đã chuyển {0} thư vào {1}.", ids.length.toLocaleString(locale), place), async () => {
				try {
					for (let i = 0; i < ids.length; i += 500) await api.update({ ids: ids.slice(i, i + 500), from: to, folder: "inbox" });
				} catch {
					notify(t("Chưa hoàn tác hết. Kiểm tra mạng rồi mở {0} để chuyển lại.", place));
				}
				changed();
			});
		} catch {
			if (ids.length) done();
			notify(t("Chưa dọn xong nhóm. Kiểm tra mạng rồi thử lại."));
		}
	}
	return (
		<>
			<button onClick={() => clear("archive")}><ArchiveIcon size={16} />{t("Lưu trữ tất cả thư")}</button>
			<button onClick={() => clear("trash")}><BroomIcon size={16} />{t("Xoá tất cả thư")}</button>
		</>
	);
}

export const categorised = (kind: Kind | null) => (kind ? t("Đã xếp vào {0}. Thư sau của người gửi này cũng vào đó.", kind.name) : t("Đã bỏ khỏi nhóm. Thư sau của người gửi này cũng không vào nhóm nào."));

interface Search {
	from: string;
	to: string;
	subject: string;
	after: string;
	before: string;
	files: boolean;
	/** The rest: words, and operators without a field here. */
	words: string;
}
/** The same operators as src/search.ts. */
function read(q: string): Search {
	const search: Search = { from: "", to: "", subject: "", after: "", before: "", files: false, words: "" };
	search.words = q.replace(/(?:^|\s)(from|to|subject|has|before|after):(?:"([^"]*)"|(\S+))/gi, (whole, name: string, quoted?: string, plain?: string) => {
		const key = name.toLowerCase() as "from" | "to" | "subject" | "has" | "before" | "after";
		if (key === "has") search.files = true;
		else if (search[key]) return whole;
		else search[key] = quoted ?? plain ?? "";
		return " ";
	}).replace(/\s+/g, " ").trim();
	return search;
}
function write(search: Search): string {
	const value = (text: string) => { const clean = text.replaceAll('"', "").trim(); return /\s/.test(clean) ? `"${clean}"` : clean; };
	const parts = (["from", "to", "subject", "after", "before"] as const).filter((key) => value(search[key])).map((key) => `${key}:${value(search[key])}`);
	return [...parts, ...(search.files ? ["has:attachment"] : []), search.words.trim()].filter(Boolean).join(" ");
}

/** Every field narrows the search; the search box then shows it as operators. */
export function FilterPanel({ q, onSearch, onClose }: { q: string; onSearch: (q: string) => void; onClose: () => void }) {
	const { me } = useShell();
	const [search, setSearch] = useState(() => read(q));
	const field = (key: "from" | "to" | "subject" | "words" | "after" | "before", label: string, hint = "") => (
		<label>{label}<input type={key === "after" || key === "before" ? "date" : "text"} maxLength={100} autoFocus={key === "from" && !touch} placeholder={hint} data-empty={search[key] ? undefined : t("Chọn ngày")} value={search[key]} onChange={(e) => setSearch({ ...search, [key]: e.target.value })} /></label>
	);
	const submit = (event: FormEvent) => { event.preventDefault(); onSearch(write(search)); onClose(); };
	const rule = { from: search.from, to: search.to, subject: search.subject, words: search.words, ...(search.files && { files: "1" }) };
	return (
		<form className="filter-panel" aria-label={t("Lọc chi tiết")} onSubmit={submit} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
			{field("from", t("Người gửi"), t("Tên, địa chỉ hoặc domain"))}
			{field("to", t("Người nhận"), t("Địa chỉ hoặc domain"))}
			{field("subject", t("Tiêu đề có"))}
			{field("words", t("Nội dung có"))}
			{field("after", t("Từ ngày"))}
			{field("before", t("Trước ngày"))}
			<label className="choice"><input type="checkbox" checked={search.files} onChange={(e) => setSearch({ ...search, files: e.target.checked })} />{t("Có tệp đính kèm")}</label>
			<div className="actions">
				{me.role === "admin" && (search.from || search.to || search.subject || search.words || search.files) && <button type="button" className="text" onClick={() => go(rulesPath(rule))}>{t("Tạo quy tắc từ bộ lọc này")}</button>}
				<span className="grow" />
				<button type="button" onClick={() => { onSearch(""); onClose(); }}>{t("Xoá lọc")}</button>
				<button className="primary">{t("Lọc thư")}</button>
			</div>
		</form>
	);
}
