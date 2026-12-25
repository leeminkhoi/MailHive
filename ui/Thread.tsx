import { useEffect, useRef, useState } from "react";
import { ArchiveIcon, ArrowBendDoubleUpLeftIcon, ArrowBendUpLeftIcon, ArrowBendUpRightIcon, ArrowLeftIcon, CaretDownIcon, CaretUpIcon, CopyIcon, DotsThreeVerticalIcon, DownloadSimpleIcon, EnvelopeSimpleIcon, FunnelIcon, PaperclipIcon, StarIcon, TranslateIcon, TrashIcon, TrayIcon, WarningOctagonIcon, XIcon } from "@phosphor-icons/react";
import { api } from "./api";
import { domainStyle } from "./domainStyle";
import { t } from "./i18n";
import { look } from "./look";
import { IconButton, initial, MoveMenu, movedText, moveMail } from "./Mail";
import { MailBody } from "./MailBody";
import { saveFile } from "./phone";
import { go, mailPath, type Route, rulesPath } from "./router";
import { fileSize, labelId, longTime, placeName, type Shell, shortTime, useShell, useShortcuts } from "./shell";
import { Menu } from "./Sidebar";
import { categorised, KindIcon, KindItems, LabelChips, LabelMenu } from "./Sort";
import { subjectLike } from "./tags";
import { ApiError, type Email, type EmailItem, type Mode, type Thread as ThreadData, type Translation } from "./types";

const copy = (text: string, { notify }: Shell) => navigator.clipboard.writeText(text).then(() => notify(t("Đã chép: {0}", text)), () => notify(t("Trình duyệt không cho chép. Bôi đen rồi chép tay.")));

export function Thread({ id, route }: { id: number; route: Route }) {
	const shell = useShell();
	const { me, labels, kinds, version, refresh, notify, compose } = shell;
	const [thread, setThread] = useState<ThreadData | null>(null);
	const [error, setError] = useState<"gone" | "offline" | null>(null);
	const [opened, setOpened] = useState<Set<number> | null>(null);
	const marked = useRef(false);

	useEffect(() => {
		api.email(id).catch(() => {}); // at the same time as the list of the conversation, not after it
		api.thread(id).then((fresh) => {
			setError(null);
			setThread(fresh);
			setOpened((before) => before ?? new Set([id, fresh.emails.at(-1)!.id, ...fresh.emails.filter((e) => !e.read).map((e) => e.id)]));
			const unread = fresh.emails.filter((e) => !e.read).map((e) => e.id);
			// Once, so "mark as unread" is not undone by the next refresh.
			if (!marked.current && unread.length) api.update({ ids: unread.slice(0, 500), read: true }).then(refresh, () => {});
			marked.current = true;
		}, (e) => !thread && setError(e instanceof ApiError && e.status === 404 ? "gone" : "offline"));
	}, [id, version]);

	const close = () => go(mailPath({ ...route, id: null }));
	const keys = useRef<Record<string, () => void>>({});
	useShortcuts({ Escape: close, ...Object.fromEntries(["r", "e", "s", "#"].map((key) => [key, () => keys.current[key]?.()])) });
	if (error) return <div className="note"><button className="text" onClick={close}>{t("Về danh sách")}</button><p className="bad" role="alert">{error === "gone" ? t("Không còn thư này. Thư có thể đã bị xoá.") : t("Không mở được thư. Kiểm tra mạng rồi thử lại.")}</p></div>;
	if (!thread || !opened) return null;

	const current = thread.emails.find((e) => e.id === id) ?? thread.emails.at(-1)!;
	const last = thread.emails.at(-1)!;
	const failed = () => notify(t("Chưa làm được. Kiểm tra mạng rồi thử lại."));
	const move = (to: string) => {
		close();
		moveMail([{ ...current, labels: thread.labels }], to, true, to === route.folder ? null : labelId(to) && route.label).then(({ undo }) => { refresh(); notify(movedText(to, 1, placeName(to, labels)), () => undo().then(refresh, failed)); }, failed);
	};
	const answer = (mode: Mode, original: EmailItem) => compose({ mode, original_id: original.id });
	const star = () => api.update({ ids: [current.id], starred: !current.starred }).then(refresh, failed);
	const label = (id: number, on: boolean) => api.label([current.id], on ? [id] : [], on ? [] : [id]).then(refresh, failed);
	const received = thread.emails.findLast((e) => !e.outgoing);
	const from = received?.from_address ?? "";
	const subject = subjectLike(received?.subject ?? "");
	async function trashLike() {
		const like = { from_text: `"${from}"`, subject_text: subject }; // quoted: ann@x.com is not joann@x.com
		try {
			const { count } = await api.previewRule(like);
			if (!count) return notify(t("Không có thư nào giống thế này trong Hộp thư đến."));
			const text = subject ? t("Mọi thư trong Hộp thư đến từ {0}, tiêu đề có “{1}”. Thư mới sau này vẫn vào bình thường.", from, subject) : t("Mọi thư trong Hộp thư đến từ {0}. Thư mới sau này vẫn vào bình thường.", from);
			if ((await shell.ask({ title: t("Chuyển {0} thư vào Thùng rác?", count), text, action: t("Xoá {0} thư", count), danger: true })) === null) return;
			const { ids } = await api.trashFitting(like);
			const back = Array.from({ length: Math.ceil(ids.length / 500) }, (_, i) => ids.slice(i * 500, (i + 1) * 500));
			close();
			refresh();
			notify(movedText("trash", ids.length, ""), () => Promise.all(back.map((ids) => api.update({ ids, folder: "inbox" }))).then(refresh, failed));
		} catch {
			failed();
		}
	}
	const kind = kinds.find((k) => k.key === received?.category);
	keys.current = {
		r: () => me.canSend && !last.failed && answer("reply", last),
		e: () => ["inbox", "sent"].includes(current.folder) && move("archive"),
		s: star,
		"#": () => current.folder !== "trash" && move("trash"),
	};
	const likeThis = me.role === "admin" && from && (
		<>
			<button onClick={() => go(rulesPath({ from, ...(subject && { subject }) }))}><FunnelIcon size={16} />{t("Tạo quy tắc")}</button>
			<button onClick={trashLike}><TrashIcon size={16} />{t("Xoá thư giống thế này")}</button>
		</>
	);
	const answers = (original: EmailItem, className: string) => me.canSend && !original.failed && (
		<div className={className}>
			<button aria-label={t("Trả lời")} onClick={() => answer("reply", original)}><ArrowBendUpLeftIcon size={16} /><span>{t("Trả lời")}</span></button>
			<button onClick={() => answer("reply_all", original)}><ArrowBendDoubleUpLeftIcon size={16} />{t("Trả lời tất cả")}</button>
			<button onClick={() => answer("forward", original)}><ArrowBendUpRightIcon size={16} />{t("Chuyển tiếp")}</button>
		</div>
	);

	return (
		<article className="thread">
			<div className="bar">
				<IconButton label={t("Về danh sách")} className="only-small" icon={<ArrowLeftIcon size={18} />} onClick={close} />
				{me.canSend && !last.failed && (
					<>
						<IconButton label={t("Trả lời")} className="not-small" icon={<ArrowBendUpLeftIcon size={18} />} onClick={() => answer("reply", last)} />
						<IconButton label={t("Trả lời tất cả")} className="not-small" icon={<ArrowBendDoubleUpLeftIcon size={18} />} onClick={() => answer("reply_all", last)} />
						<IconButton label={t("Chuyển tiếp")} className="not-small" icon={<ArrowBendUpRightIcon size={18} />} onClick={() => answer("forward", last)} />
						<span className="rule" />
					</>
				)}
				<IconButton label={current.starred ? t("Bỏ sao") : t("Gắn sao")} className={`star not-small ${current.starred ? "on" : ""}`} icon={<StarIcon size={18} weight={current.starred ? "fill" : "regular"} />} onClick={star} />
				<IconButton label={t("Đánh dấu chưa đọc")} icon={<EnvelopeSimpleIcon size={18} />} onClick={() => { close(); api.update({ ids: [current.id], read: false }).then(refresh, failed); }} />
				{["inbox", "sent"].includes(current.folder) ? <IconButton label={t("Lưu trữ")} icon={<ArchiveIcon size={18} />} onClick={() => move("archive")} /> : <IconButton label={t("Về Hộp thư đến")} icon={<TrayIcon size={18} />} onClick={() => move("inbox")} />}
				{current.folder !== "spam" && <IconButton label={t("Đánh dấu spam")} className="not-small" icon={<WarningOctagonIcon size={18} />} onClick={() => move("spam")} />}
				<MoveMenu folder={route.label ? route.folder : current.folder} onMove={move} />
				<LabelMenu has={(id) => thread.labels.includes(id)} onSet={label} />
				<span className="grow" />
				{current.folder !== "trash" && <IconButton label={t("Xoá")} icon={<TrashIcon size={18} />} onClick={() => move("trash")} />}
				<Menu label={t("Thao tác khác")} className="icon just-small" icon={<DotsThreeVerticalIcon size={20} weight="bold" />}>
					{likeThis}
					{current.folder !== "spam" && <button onClick={() => move("spam")}><WarningOctagonIcon size={16} />{t("Đánh dấu spam")}</button>}
					{thread.emails[0]!.subject && <button onClick={() => copy(thread.emails[0]!.subject!, shell)}><CopyIcon size={16} />{t("Chép tiêu đề")}</button>}
				</Menu>
				<IconButton label={t("Đóng thư")} className="not-small" icon={<XIcon size={18} />} onClick={close} />
			</div>
			<div className="scroll">
				<header className="title">
					<h1>{thread.emails[0]!.subject || t("Không có tiêu đề")}{thread.emails[0]!.subject && <IconButton label={t("Chép tiêu đề")} className="not-small" icon={<CopyIcon size={16} />} onClick={() => copy(thread.emails[0]!.subject!, shell)} />}</h1>
					<IconButton label={current.starred ? t("Bỏ sao") : t("Gắn sao")} className={`star just-small ${current.starred ? "on" : ""}`} icon={<StarIcon size={18} weight={current.starred ? "fill" : "regular"} />} onClick={star} />
					<div className="tags">
						<button className="tag" title={t("Chỉ xem thư của domain này")} style={domainStyle(last.domain)} onClick={() => go(mailPath({ ...route, domain: last.domain, ...(matchMedia("(max-width: 1100px)").matches && { id: null }) }))}>{last.domain}</button>
						{thread.emails.length > 1 && <span className="not-small" title={t("{0} thư trong hội thoại", thread.emails.length)}>{t("{0} thư", thread.emails.length)}</span>}
						{received && (
							<Menu label={t("Đổi nhóm của thư")} className="kind" icon={<>{kind && <KindIcon of={kind.key} size={14} />}{kind?.name ?? t("Chưa phân loại")}<CaretDownIcon size={11} /></>}>
								<KindItems current={kind?.key ?? null} onPick={(to) => api.categorise([received.id], to?.key ?? "").then(() => { refresh(); notify(categorised(to)); }, failed)} />
							</Menu>
						)}
						{likeThis && <Menu label={t("Lọc thư giống thế này")} className="kind not-small" icon={<><FunnelIcon size={14} />{t("Lọc")}<CaretDownIcon size={11} /></>}>{likeThis}</Menu>}
						<LabelChips ids={thread.labels} onRemove={(id) => label(id, false)} />
					</div>
				</header>
				{me.canSend && thread.drafts.map((draft) => (
					<button key={draft.id} className="draft-card" onClick={() => compose({ draft: draft.id })}>
						<b>{t("Thư nháp của bạn")}</b>
						<span>{draft.preview || t("Chưa viết gì")}</span>
						<span className="link">{t("Viết tiếp")}</span>
					</button>
				))}
				{thread.emails.toReversed().map((email) => (
					<Message key={email.id} email={email} open={opened.has(email.id)} onToggle={() => setOpened(new Set(opened.has(email.id) ? [...opened].filter((x) => x !== email.id) : [...opened, email.id]))}>
						{answers(email, email.id === last.id ? "answers not-small" : "answers")}
					</Message>
				))}
			</div>
			{answers(last, "answer-bar just-small")}
		</article>
	);
}

function Message({ email, open, onToggle, children }: { email: EmailItem; open: boolean; onToggle: () => void; children: React.ReactNode }) {
	const shell = useShell();
	const [full, setFull] = useState<Email | null>(null);
	const [error, setError] = useState(false);
	const [translated, setTranslated] = useState<Translation | null>(null);
	const [showing, setShowing] = useState<"original" | "busy" | "translation">("original");
	const [details, setDetails] = useState(false); // one line of the addresses until asked
	const into = look("translation") as "vi" | "en";
	const translateInto = into === "en" ? t("Dịch sang tiếng Anh") : t("Dịch sang tiếng Việt");
	const translate = () => {
		if (translated) return setShowing("translation");
		setShowing("busy");
		api.translate(email.id, into).then((done) => { setTranslated(done); setShowing("translation"); }, (e) => { setShowing("original"); shell.notify(e instanceof ApiError && e.status === 502 ? t("AI dịch thư không trả lời. Quản trị viên kiểm tra ở Cài đặt, API.") : t("Chưa dịch được. Thử lại sau ít phút.")); });
	};
	useEffect(() => {
		if (open && !full) api.email(email.id).then((mail) => { setFull(mail); setError(false); }, () => setError(true));
	}, [open]);
	const split = (list: string | null | undefined) => (list ?? "").split(",").map((address) => address.trim()).filter(Boolean);
	const listed = [split(full?.to_list), split(full?.cc_list), split(full?.bcc_list)] as const;
	const to = listed[0].length ? listed[0] : split(email.to_address);
	// A mailing list or a hidden copy names other people than the address it came in on.
	const via = email.outgoing || !full || [...to, ...listed.flat()].includes(email.to_address) ? [] : [email.to_address];
	const addresses = ([[t("Từ"), split(email.from_address)], [t("Tới"), to], ["Cc", listed[1]], ["Bcc", listed[2]], [t("Nhận tại"), via]] as const).filter(([, list]) => list.length);
	const line = addresses.find(([, list]) => list === to) ?? addresses[0];
	const names: Record<string, string> = { ...full?.names, ...(email.from_name && email.from_address && { [email.from_address]: email.from_name }) };
	// Without a name what stands before the @ will do for an address of ours: the domain is above the mail.
	const called = (address: string) => names[address] || (address.endsWith(`@${email.domain}`) ? address.slice(0, address.lastIndexOf("@")) : address);
	const name = email.from_name || email.from_address || t("Không rõ người gửi");

	return (
		<section className={`message ${open ? "open" : ""}`}>
			<button className="head" aria-expanded={open} onClick={onToggle}>
				<span className={`avatar ${email.outgoing ? "ours" : ""}`} aria-hidden="true">{initial(name)}</span>
				<span className="who">
					<b>{name}</b>
					{!open && <span className="soft">{email.preview}</span>}
					{open && email.from_name && <span className="soft not-small">{email.from_address}</span>}
				</span>
				{email.folder !== "inbox" && <span className="where">{placeName(email.folder, shell.labels)}</span>}
				{!open && email.attachment_count > 0 && <PaperclipIcon size={15} />}
				<time dateTime={email.received_at} title={longTime(email.received_at)}>{open ? longTime(email.received_at) : shortTime(email.received_at)}</time>
				{open ? <CaretUpIcon size={14} /> : <CaretDownIcon size={14} />}
			</button>
			{open && (
				<div className={`meta ${details ? "all" : ""}`}>
					{line && <button className="brief" aria-expanded={details} onClick={() => setDetails(!details)}><span>{line[0]} {(full || error) && line[1].map(called).join(", ")}</span>{details ? <CaretUpIcon size={12} /> : <CaretDownIcon size={12} />}</button>}
					<dl className="addresses">
						{addresses.map(([label, list]) => (
							<div key={label}>
								<dt>{label}</dt>
								<dd>
									{list.map((address, i) => <button key={i} title={t("Bấm để chép")} aria-label={t("Chép {0}", address)} onClick={() => copy(address, shell)}><span>{names[address] && <b>{names[address]} </b>}{address}</span><CopyIcon size={13} /></button>)}
									{list.length > 1 && <button className="link" onClick={() => copy(list.join(", "), shell)}>{t("Chép cả {0}", list.length)}</button>}
								</dd>
							</div>
						))}
					</dl>
					{full && !full.failed && (
						<div className="translate">
							{showing === "translation"
								? <><button className="text" onClick={() => setShowing("original")}><TranslateIcon size={16} />{t("Xem bản gốc")}</button><span className="soft">{translated!.cut ? t("Máy dịch, có thể sai. Thư quá dài nên chỉ dịch phần đầu.") : t("Máy dịch, có thể sai.")}</span></>
								: <button className="text" disabled={showing === "busy"} aria-label={showing === "busy" ? undefined : translateInto} onClick={translate}><TranslateIcon size={16} />{showing === "busy" ? t("Đang dịch") : <><span className="not-small">{translateInto}</span><span className="just-small">{t("Dịch")}</span></>}</button>}
						</div>
					)}
				</div>
			)}
			{open && (
				<div className="body">
					{error && <p className="bad" role="alert">{t("Không tải được nội dung. Đóng thư rồi mở lại.")}</p>}
					{full && (full.failed ? <p className="bad">{t("Hệ thống không đọc được nội dung thư này. Tải thư gốc để xem.")}</p> : <MailBody email={showing === "translation" ? { ...full, html_body: translated!.html ?? null, text_body: translated!.text ?? null } : full} />)}
					{full && full.attachments.length > 0 && (
						<ul className="files">
							{full.attachments.map((file, index) => (
								<li key={index}><a href={api.attachmentUrl(full.id, index)} download={file.name} onClick={(e) => saveFile(e, api.attachmentUrl(full.id, index), file.name, shell)}><PaperclipIcon size={16} /><span>{file.name}</span><small>{fileSize(file.size)}</small></a></li>
							))}
						</ul>
					)}
					{children}
					{!email.outgoing && <a className="raw" href={api.rawUrl(email.id)} download onClick={(e) => saveFile(e, api.rawUrl(email.id), `${email.id}.eml`, shell)}><DownloadSimpleIcon size={14} />{t("Tải thư gốc (.eml)")}</a>}
				</div>
			)}
		</section>
	);
}
