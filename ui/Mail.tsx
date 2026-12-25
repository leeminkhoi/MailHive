import { type DragEvent, Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { ArchiveIcon, ArrowsClockwiseIcon, BroomIcon, EnvelopeOpenIcon, EnvelopeSimpleIcon, KeyboardIcon, MagnifyingGlassIcon, PaperclipIcon, PlusIcon, SignInIcon, StackIcon, StarIcon, TrashIcon, TrayIcon, WarningOctagonIcon, XIcon } from "@phosphor-icons/react";
import { api, listOf, readyMail } from "./api";
import { DomainFilter } from "./DomainFilter";
import { t } from "./i18n";
import { pullToReload, renewed, touch } from "./phone";
import { go, mailPath, type Route } from "./router";
import { dayGroup, dragged, labelId, placeName, shortTime, useShell, useShortcuts } from "./shell";
import { Menu } from "./Sidebar";
import { categorised, ClearItems, FILTERS, KindIcon, KindItems, LabelChips, LabelIcon, LabelMenu, newLabel } from "./Sort";
import { Thread } from "./Thread";
import type { Change, DraftRow, EmailItem, EmailRow, Kind } from "./types";

const HINTS: Record<string, string> = {
	inbox: t("Thư mới gửi tới các domain sẽ hiện ở đây."),
	starred: t("Bấm ngôi sao ở một thư để giữ nó ở đây."),
	sent: t("Thư bạn và đồng nghiệp gửi đi sẽ hiện ở đây."),
	drafts: t("Thư đang viết dở được lưu ở đây, chỉ bạn thấy."),
	archive: t("Chuyển thư đã xong vào đây để hộp thư đến gọn hơn."),
	spam: t("Đánh dấu spam ở một thư để chuyển nó vào đây."),
	trash: t("Thư đã xoá nằm ở đây tới khi hệ thống dọn, {days} ngày sau ngày nhận."),
};

export function Mail({ route }: { route: Route }) {
	const { version } = useShell();
	return (
		<main className={`mail ${route.id ? "reading" : ""}`}>
			<div className="panes">
				{route.folder === "drafts" && !route.q ? <Drafts key={version} /> : <List key={[route.dash, route.folder, route.domain, route.category, route.filter, route.q].join("|")} route={route} />}
				{route.id && <section className="reader" aria-label={t("Nội dung thư")}><Thread key={route.id} id={route.id} route={route} /></section>}
			</div>
		</main>
	);
}

const Empty = ({ icon, title, text, children }: { icon: ReactNode; title: string; text?: string; children?: ReactNode }) => <div className="empty">{icon}<b>{title}</b>{text && <p>{text}</p>}{children}</div>;

const KEYS = [["j", t("Thư sau")], ["k", t("Thư trước")], ["r", t("Trả lời")], ["e", t("Lưu trữ")], ["s", t("Gắn sao")], ["#", t("Xoá")], ["c", t("Soạn thư")], ["/", t("Tìm")], ["d", t("Chọn domain")], ["Esc", t("Đóng thư")]];
const Keys = () => <dl className="keys" aria-label={t("Phím tắt")}>{KEYS.map(([key, name]) => <div key={key}><dt><kbd>{key}</kbd></dt><dd>{name}</dd></div>)}</dl>;

function Drafts() {
	const { compose } = useShell();
	const [drafts, setDrafts] = useState<DraftRow[] | null>(null);
	const [error, setError] = useState(false);
	useEffect(() => void api.drafts().then(setDrafts, () => setError(true)), []);
	return (
		<section className="list" aria-label={t("Thư nháp")}>
			<header className="bar"><h1>{t("Thư nháp")}</h1></header>
			{error && <p className="note bad" role="alert">{t("Không tải được thư nháp. Tải lại trang để thử lại.")}</p>}
			{drafts?.length === 0 && <Empty icon={<EnvelopeSimpleIcon size={44} weight="thin" />} title={t("Không có thư nháp")} text={HINTS.drafts} />}
			<ul>
				{drafts?.map((draft) => (
					<li key={draft.id} className="row">
						<button className="open" onClick={() => compose({ draft: draft.id })}>
							<span className="line"><span className="who"><span className="people">{draft.to_list ? t("Tới: {0}", draft.to_list) : t("Chưa có người nhận")}</span></span><time>{shortTime(draft.updated_at)}</time></span>
							<span className="subject">{draft.subject || t("Không có tiêu đề")}<span className="preview"> {draft.preview}</span></span>
							{draft.sending_at && <span className="bad">{t("Lần gửi trước chưa rõ kết quả")}</span>}
						</button>
					</li>
				))}
			</ul>
		</section>
	);
}

/** As many as one request may change (UPDATE_MAX in src/mailbox.ts). */
const MOST = 500;

function List({ route }: { route: Route }) {
	const { me, version, labels, kinds, refresh, notify, ask } = useShell();
	const { folder, domain, category, q, label } = route;
	const filters = route.filter.split(",").filter(Boolean);
	const flat = !!q || folder === "starred"; // single mails from several folders, not conversations of one
	const [emails, setEmails] = useState<EmailRow[] | null>(null);
	const [cursor, setCursor] = useState<string | null>(null);
	const [error, setError] = useState(false);
	const [loading, setLoading] = useState(false);
	const [picked, setPicked] = useState<Set<number>>(new Set());
	const extended = useRef(false);
	const request = useRef(0);
	const anchor = useRef<number | null>(null); // the row ticked last: Shift takes all up to the next
	const shift = useRef(false);
	const hover = useRef(0);

	const page = (from: string) => api.emails(listOf(route, from));
	// Only the answer to the latest request counts.
	async function load(from: string) {
		const mine = ++request.current;
		setLoading(true);
		setError(false);
		try {
			const { emails: more, nextCursor } = await page(from);
			if (mine !== request.current) return;
			extended.current = from !== "";
			setEmails((before) => (from && before ? [...before, ...more] : more));
			setCursor(nextCursor);
		} catch {
			if (mine === request.current) setError(true);
		}
		if (mine === request.current) setLoading(false);
	}
	// Someone who has scrolled down through older pages is not thrown back to the first.
	useEffect(() => void (extended.current || load("")), [version]);
	useEffect(() => () => void request.current++, []);
	useEffect(() => {
		const moved = () => void load("");
		addEventListener("mail-moved", moved);
		return () => removeEventListener("mail-moved", moved);
	}, []);

	const reload = () => { refresh(); return load(""); };
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => pullToReload(box.current!, async () => ((await renewed()) ? location.reload() : reload())), []);

	const patch = (ids: number[], change: Partial<EmailRow>) => setEmails((before) => before?.map((e) => (ids.includes(e.id) ? { ...e, ...change } : e)) ?? null);
	const failed = () => { notify(t("Chưa làm được. Kiểm tra mạng rồi thử lại.")); load(""); };
	const rows = emails?.filter((e) => picked.has(e.id)) ?? [];
	const all = rows.length > 0 && rows.length === Math.min(emails!.length, MOST);

	function pick(email: EmailRow, on: boolean) {
		const [a, b] = [emails!.findIndex((e) => e.id === anchor.current), emails!.indexOf(email)];
		const range = shift.current && a >= 0 ? emails!.slice(Math.min(a, b), Math.max(a, b) + 1) : [email];
		anchor.current = email.id;
		const next = new Set(picked);
		for (const { id } of range) on ? next.size < MOST && next.add(id) : next.delete(id);
		setPicked(next);
	}
	/** Reads older pages until there are MOST, and picks them all. */
	async function pickOlder() {
		const mine = ++request.current;
		setLoading(true);
		const found = [...emails!];
		let next = cursor;
		try {
			while (next && found.length < MOST) {
				const older = await page(next);
				if (mine !== request.current) return;
				found.push(...older.emails);
				next = older.nextCursor;
			}
		} catch {
			notify(t("Chưa đọc hết thư cũ. Kiểm tra mạng rồi thử lại."));
		}
		if (mine !== request.current) return;
		extended.current = true;
		setEmails(found);
		setCursor(next);
		setPicked(new Set(found.slice(0, MOST).map((e) => e.id)));
		setLoading(false);
	}

	function mark(items: EmailRow[], read: boolean) {
		const ids = items.map((e) => e.id);
		patch(ids, { read: Number(read), thread_unread: read ? 0 : 1 });
		setPicked(new Set());
		// Unread: only the mail shown, or the whole conversation would look new.
		api.update({ ids, read, ...(read && !flat && { thread: true, ...(!label && { from: folder }) }) }).then(refresh, failed);
	}
	function star(email: EmailRow) {
		patch([email.id], { starred: 1 - email.starred });
		api.update({ ids: [email.id], starred: !email.starred }).then(refresh, failed);
	}
	async function move(items: EmailRow[], to: string) {
		const ids = items.map((e) => e.id);
		const added = labelId(to);
		const dropped = added && label !== added ? label : null;
		// A search, the stars and a label also show mail that is in another folder now.
		const stays = (e: EmailRow) => !dropped && (flat || label ? ![to, folder].some((f) => f === "spam" || f === "trash") : placeAfter(e, to) === folder);
		setEmails((before) => before?.flatMap((e) => (!ids.includes(e.id) ? e : stays(e) ? { ...e, folder: placeAfter(e, to), labels: added && !e.labels.includes(added) ? [...e.labels, added] : e.labels } : [])) ?? null);
		setPicked(new Set());
		if (route.id && ids.includes(route.id)) go(mailPath({ ...route, id: null }));
		const emptied = items.length === emails?.length && !items.some(stays);
		moveMail(items, to, !flat, dropped).then(({ undo }) => { refresh(); if (emptied) load(""); notify(movedText(to, items.length, placeName(to, labels)), () => undo().then(() => { load(""); refresh(); }, failed)); }, failed);
	}
	function setLabel(items: EmailRow[], id: number, on: boolean) {
		for (const item of items) patch([item.id], { labels: on ? [...new Set([...item.labels, id])] : item.labels.filter((x) => x !== id) });
		api.label(items.map((e) => e.id), on ? [id] : [], on ? [] : [id]).then(() => { refresh(); if (label === id) load(""); }, failed);
	}
	function categorise(items: EmailRow[], to: Kind | null) {
		const received = items.filter((e) => !e.outgoing).map((e) => e.id);
		if (!received.length) return notify(t("Chỉ phân loại được thư nhận."));
		setPicked(new Set());
		api.categorise(received, to?.key ?? "").then(() => { load(""); refresh(); notify(categorised(to)); }, failed);
	}
	function drag(event: DragEvent, email: EmailRow) {
		const items = picked.has(email.id) ? rows : [email];
		dragged.current = {
			move: (to) => { const moving = items.filter((e) => e.folder !== to); if (moving.length) move(moving, to); },
			categorise: (to) => categorise(items, kinds.find((k) => k.key === to) ?? null),
		};
		const ghost = Object.assign(document.createElement("div"), { className: "ghost", textContent: items.length > 1 ? t("{0} thư", items.length) : email.subject || t("1 thư") });
		document.body.append(ghost);
		event.dataTransfer.setDragImage(ghost, -12, -8);
		event.dataTransfer.effectAllowed = "move";
		setTimeout(() => ghost.remove());
	}
	const step = (by: number) => {
		if (!emails?.length) return;
		const at = emails.findIndex((e) => e.id === route.id);
		const next = emails[at < 0 ? 0 : at + by];
		if (!next) return;
		go(mailPath({ ...route, id: next.id }), route.id !== null);
		document.getElementById(`mail-${next.id}`)?.scrollIntoView({ block: "nearest" });
	};
	useShortcuts({ j: () => step(1), k: () => step(-1) });
	// Opening and closing a mail changes the width of the list, and with it the height of its rows.
	const last = useRef(route.id);
	useEffect(() => {
		if (!route.id !== !last.current) document.getElementById(`mail-${route.id ?? last.current}`)?.scrollIntoView({ block: "center" });
		last.current = route.id;
	}, [route.id]);
	async function destroy(items: EmailRow[] | null) {
		const answer = await ask(items
			? { title: t("Xoá vĩnh viễn {0} thư?", items.length), text: t("Không lấy lại được, kể cả tệp đính kèm."), action: t("Xoá vĩnh viễn"), danger: true }
			: { title: t("Dọn sạch thùng rác?"), text: t("Xoá vĩnh viễn mọi thư trong thùng rác của {0}. Không lấy lại được.{1}", domain.replaceAll(",", ", ") || t("tất cả domain{0}", route.dash ? t(" ở mục {section}") : ""), route.dash ? t(" Thư trên {section} vẫn còn.") : ""), action: t("Dọn thùng rác"), danger: true });
		if (answer === null) return;
		setPicked(new Set());
		try {
			if (items) for (let i = 0; i < items.length; i += 100) await api.deleteForever({ ids: items.slice(i, i + 100).map((e) => e.id) });
			else while ((await api.deleteForever({ all: true, dash: route.dash, domain })).deleted > 0);
			go(mailPath({ ...route, id: null }));
			load("");
			refresh();
		} catch {
			failed();
		}
	}

	const heading = q ? t("Kết quả tìm") : label ? labels.find((l) => l.id === label)?.name ?? t("Nhãn") : category ? kinds.find((k) => k.key === category)?.name ?? t("Hộp thư đến") : placeName(folder, labels);
	// Only when the list shows all that would go.
	const clearable = folder === "inbox" && !q && !filters.length && !!emails?.length && kinds.find((k) => k.key === category);
	const quick = (items: EmailRow[]) => (
		<>
			{items.every((e) => ["archive", "spam", "trash"].includes(e.folder)) ? <IconButton label={t("Về Hộp thư đến")} icon={<TrayIcon size={17} />} onClick={() => move(items, "inbox")} /> : <IconButton label={t("Lưu trữ")} icon={<ArchiveIcon size={17} />} onClick={() => move(items, "archive")} />}
			{items.some((e) => (flat ? !e.read : e.thread_unread > 0)) ? <IconButton label={t("Đánh dấu đã đọc")} icon={<EnvelopeOpenIcon size={17} />} onClick={() => mark(items, true)} /> : <IconButton label={t("Đánh dấu chưa đọc")} icon={<EnvelopeSimpleIcon size={17} />} onClick={() => mark(items, false)} />}
			{folder !== "trash" ? <IconButton label={t("Xoá")} icon={<TrashIcon size={17} />} onClick={() => move(items, "trash")} /> : me.role === "admin" && <IconButton label={t("Xoá vĩnh viễn")} icon={<TrashIcon size={17} />} onClick={() => destroy(items)} />}
		</>
	);

	return (
		<section className="list" aria-label={t("Danh sách thư")}>
			<header className="bar">
				{!!emails?.length && <label className="pick-all" title={all ? t("Bỏ chọn tất cả") : t("Chọn tất cả")}><input type="checkbox" aria-label={t("Chọn tất cả")} ref={(box) => { if (box) box.indeterminate = rows.length > 0 && !all; }} checked={all} onChange={() => setPicked(new Set(all ? [] : emails.slice(0, MOST).map((e) => e.id)))} /></label>}
				{rows.length > 0 ? (
					<>
						<IconButton className="not-small" label={t("Bỏ chọn")} icon={<XIcon size={17} />} onClick={() => setPicked(new Set())} />
						<b className="grow">{rows.length}<span className="not-small"> {t("đã chọn")}</span></b>
						{quick(rows)}
						<MoveMenu folder={folder} onMove={(to) => move(rows, to)} />
						<LabelMenu has={(id) => rows.every((e) => e.labels.includes(id))} onSet={(id, on) => setLabel(rows, id, on)} />
						<Menu label={t("Xếp vào nhóm")} icon={<StackIcon size={17} />}><KindItems onPick={(to) => categorise(rows, to)} /></Menu>
					</>
				) : (
					<>
						<h1>{heading}</h1>
						<DomainFilter route={route} />
						{folder === "trash" && me.role === "admin" && !!emails?.length && !q && <button className="text" onClick={() => destroy(null)}>{t("Dọn thùng rác")}</button>}
						{clearable && <Menu label={t("Dọn nhóm {0}", clearable.name)} icon={<BroomIcon size={18} />}><ClearItems kind={clearable} route={route} /></Menu>}
						{!route.id && <div className="shortcuts"><Menu label={t("Phím tắt")} icon={<KeyboardIcon size={18} />}><Keys /></Menu></div>}
						<IconButton label={t("Tải lại")} icon={<ArrowsClockwiseIcon size={17} className={loading ? "spin" : ""} />} onClick={reload} />
					</>
				)}
			</header>
			<div className="quick-filters" role="group" aria-label={t("Lọc nhanh")}>
				{Object.entries(FILTERS).filter(([id]) => !(id === "starred" && folder === "starred") && !(id === "unanswered" && folder === "sent")).map(([id, name]) => (
					<button key={id} aria-pressed={filters.includes(id)} onClick={() => go(mailPath({ ...route, id: null, filter: (filters.includes(id) ? filters.filter((f) => f !== id) : [...filters, id]).join(",") }), true)}>{name}</button>
				))}
			</div>
			{all && (cursor || emails!.length > MOST) && (
				<p className="picked-all" role="status">
					{rows.length < MOST ? <>{t("Đã chọn {0} thư đang hiện.", rows.length)} <button className="text" disabled={loading} onClick={pickOlder}>{loading ? t("Đang đọc thư cũ") : t("Chọn cả thư cũ hơn, tối đa {0}", MOST)}</button></> : t("Đã chọn {0} thư, mức tối đa một lần. Làm xong thì chọn tiếp.", MOST)}
				</p>
			)}
			<div className="rows" ref={box}>
				<div className="pull" aria-hidden="true"><ArrowsClockwiseIcon size={20} /></div>
				{error && <p className="note bad" role="alert">{t("Không tải được thư. Bấm nút tải lại để thử lại.")}</p>}
				{!emails && !error && <div className="skeleton" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => <div key={i} />)}</div>}
				{emails?.length === 0 && !error && (q
					? <Empty icon={<MagnifyingGlassIcon size={44} weight="thin" />} title={t("Không tìm thấy thư nào")} text={t("Thử từ ngắn hơn, hoặc bấm nút lọc cạnh ô tìm để lọc theo người gửi, tiêu đề, ngày.")} />
					: filters.length ? <Empty icon={<TrayIcon size={44} weight="thin" />} title={t("Không có thư khớp bộ lọc")}><button onClick={() => go(mailPath({ ...route, filter: "" }), true)}>{t("Bỏ lọc")}</button></Empty>
					: <Empty icon={<TrayIcon size={44} weight="thin" />} title={t("Chưa có thư")} text={category ? t("Thư thuộc nhóm này sẽ tự vào đây. Kéo thư thả vào tên nhóm ở menu để xếp lại.") : label ? t("Kéo thư thả vào tên nhãn ở menu để chuyển thư tới đây.") : route.dash && folder === "inbox" ? t("Thư các domain đang về {section} sẽ có thêm một bản ở đây.") : HINTS[folder]} />)}
				<ul className={picked.size ? "picking" : ""}>
					{emails?.map((email, i) => {
						const unread = flat ? !email.read : email.thread_unread > 0;
						const day = dayGroup(email.received_at);
						const people = who(email, flat);
						const kind = !category && email.category && email.category !== "person" ? kinds.find((k) => k.key === email.category) : null;
						return (
							<Fragment key={email.id}>
							{(i === 0 || dayGroup(emails[i - 1]!.received_at) !== day) && <li className="day">{day}</li>}
							<li id={`mail-${email.id}`} draggable={!touch} onDragStart={(e) => drag(e, email)} onDragEnd={() => (dragged.current = null)} className={`row ${unread ? "unread" : ""}`} aria-current={route.id === email.id || undefined}>
								<label className="pick">
									<span className="avatar" aria-hidden="true">{initial(people.replace(t("Tới: {0}", ""), ""))}</span>
									<input type="checkbox" aria-label={t("Chọn thư {0}", email.subject ?? "")} checked={picked.has(email.id)} onClick={(e) => (shift.current = e.shiftKey)} onChange={(e) => pick(email, e.target.checked)} />
								</label>
								<button className={`icon star ${email.starred ? "on" : ""}`} aria-pressed={!!email.starred} aria-label={t("Gắn sao")} onClick={() => star(email)}><StarIcon size={17} weight={email.starred ? "fill" : "regular"} /></button>
								<button
									className="open"
									onPointerEnter={(e) => { clearTimeout(hover.current); if (e.pointerType === "mouse" && route.id !== email.id) hover.current = window.setTimeout(() => readyMail(email.id), 80); }} // not each row passed on the way
									onPointerLeave={() => clearTimeout(hover.current)}
									onPointerDown={() => route.id !== email.id && readyMail(email.id)}
									onClick={() => go(mailPath({ ...route, id: email.id }))}
								>
									<span className="line">
										<span className="who">
											{unread && <i className="new" title={t("Chưa đọc")} />}
											<span className="people">{people}</span>
											{!flat && email.thread_count > 1 && <span className="count">{email.thread_count}</span>}
											{!!email.has_draft && <span className="draft">{t("Nháp")}</span>}
										</span>
										{email.attachment_count > 0 && <PaperclipIcon size={14} aria-label={t("Có tệp đính kèm")} />}
										<time dateTime={email.received_at}>{shortTime(email.received_at)}</time>
									</span>
									<span className="subject">{email.failed ? t("Không đọc được thư này") : email.subject || t("Không có tiêu đề")}<span className="preview"> {email.preview}</span></span>
									<span className="marks">
										<span className="address">{email.outgoing ? email.from_address : email.to_address}</span>
										{(flat || (!!label && email.folder !== "archive")) && <span className="where">{placeName(email.folder, labels)}</span>}
										<span className="kind">{kind && <><KindIcon of={kind.key} size={13} />{kind.name}</>}</span>
										<LabelChips ids={email.labels.filter((id) => id !== label)} />
									</span>
								</button>
								<div className="quick">{quick([email])}</div>
							</li>
							</Fragment>
						);
					})}
				</ul>
				{cursor && <button className="more" disabled={loading} onClick={() => load(cursor)}>{t("Xem thư cũ hơn")}</button>}
			</div>
		</section>
	);
}

/** The letter in a sender's circle. */
export const initial = (name: string) => (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? "?").toUpperCase();

function who(email: EmailRow, flat: boolean): string {
	if (email.outgoing && (flat || email.folder === "sent" || email.thread_count <= 1)) return t("Tới: {0}", email.to_address);
	const names = (flat ? [email.from_name || email.from_address || ""] : email.people).map((name) => name || (flat ? t("Không rõ người gửi") : t("Tôi")));
	return names.length > 3 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ") || t("Không rõ người gửi");
}

/** The folder a mail is in once moved: to a label means out of the inbox, and what we sent stays in Sent. */
const placeAfter = ({ folder }: { folder: string }, to: string) => (!labelId(to) ? to : folder === "sent" ? folder : "archive");

/**
 * Moves conversations (or single mails) out of the folder each is in; undo puts exactly those back.
 * To a label ("label-<id>") as in Gmail: they get it, lose the one they were found under, and leave the inbox.
 */
export async function moveMail(items: Pick<EmailRow, "id" | "folder" | "labels">[], to: string, thread: boolean, dropped: number | null = null): Promise<{ undo: () => Promise<unknown> }> {
	const added = labelId(to);
	const back: Change[] = [];
	const labelled = items.filter((e) => added && !e.labels.includes(added)).map((e) => e.id);
	const unlabelled = items.filter((e) => dropped && e.labels.includes(dropped)).map((e) => e.id);
	if (labelled.length) await api.label(labelled, [added!], []);
	const byFolder = Map.groupBy(items.filter((e) => placeAfter(e, to) !== e.folder), (e) => e.folder);
	for (const [from, group] of byFolder) {
		const { ids } = await api.update({ ids: group.map((e) => e.id), thread, from, folder: placeAfter({ folder: from }, to) });
		for (let i = 0; i < ids.length; i += 500) back.push({ ids: ids.slice(i, i + 500), folder: from });
	}
	// Last, and in undo first: that label may be what lets the user see the mail.
	if (unlabelled.length) await api.label(unlabelled, [], [dropped!]);
	return {
		undo: async () => {
			if (unlabelled.length) await api.label(unlabelled, [dropped!], []);
			await Promise.all(back.map(api.update));
			if (labelled.length) await api.label(labelled, [], [added!]);
		},
	};
}
export const movedText = (to: string, count: number, name: string) => (to === "trash" ? t("Đã xoá {0} thư.", count) : t("Đã chuyển {0} thư vào {1}.", count, name));

export const IconButton = ({ label, icon, onClick, className = "" }: { label: string; icon: ReactNode; onClick: () => void; className?: string }) => <button type="button" className={`icon ${className}`} aria-label={label} title={label} onClick={onClick}>{icon}</button>;

export function MoveMenu({ folder, onMove }: { folder: string; onMove: (to: string) => void }) {
	const shell = useShell();
	const { labels } = shell;
	const option = (id: string, icon: ReactNode) => id !== folder && <button key={id} onClick={() => onMove(id)}>{icon}{placeName(id, labels)}</button>;
	return (
		<Menu label={t("Chuyển tới")} icon={<SignInIcon size={17} />}>
			{option("inbox", <TrayIcon size={16} />)}
			{option("archive", <ArchiveIcon size={16} />)}
			{option("spam", <WarningOctagonIcon size={16} />)}
			{labels.map((l) => option(`label-${l.id}`, <LabelIcon color={l.color} />))}
			<button onClick={() => newLabel(shell).then((l) => l && onMove(`label-${l.id}`))}><PlusIcon size={16} />{t("Nhãn mới")}</button>
		</Menu>
	);
}
