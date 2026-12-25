import Placeholder from "@tiptap/extension-placeholder";
import { type Editor, EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";
import { ArrowClockwiseIcon, ArrowCounterClockwiseIcon, CaretDownIcon, LinkSimpleIcon, ListBulletsIcon, ListNumbersIcon, MinusIcon, PaperclipIcon, PaperPlaneTiltIcon, QuotesIcon, TextBIcon, TextItalicIcon, TextStrikethroughIcon, TextUnderlineIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { api } from "./api";
import { t } from "./i18n";
import { IconButton } from "./Mail";
import { fileSize, longTime, useShell } from "./shell";
import { ApiError, type Draft, type DraftText, type Email, type Mode, type Sender } from "./types";
import { MailBody } from "./MailBody";

const TITLES: Record<Mode, string> = { new: t("Thư mới"), reply: t("Trả lời"), reply_all: t("Trả lời tất cả"), forward: t("Chuyển tiếp") };
const SAVE_MS = 1200;

const ERRORS: Record<string, string> = {
	from: t("Chọn domain và nhập phần trước @ của địa chỉ gửi."),
	domain: t("Domain này chưa bật gửi thư, hoặc bạn không được gửi từ đó. Nhờ quản trị viên bật ở trang Domain."),
	recipient: t("Thêm ít nhất một người nhận."),
	recipients: t("Tối đa 50 người nhận mỗi thư, tính cả Cc và Bcc."),
	subject: t("Tiêu đề quá dài."),
	original: t("Thư gốc không còn. Bỏ phần kèm thư gốc rồi gửi lại."),
	hourly: t("Bạn đã gửi 60 thư trong một giờ. Đợi một lúc rồi gửi tiếp."),
	sending: t("Thư này đang được gửi hoặc vừa sửa ở nơi khác. Kiểm tra mục Đã gửi trước khi thử lại."),
	unknown: t("Mất kết nối khi đang gửi, chưa rõ thư đã đi hay chưa. Hỏi người nhận trước khi gửi lại; thư nháp mở lại được sau 10 phút."),
	unsaved: t("Thư đã gửi đi nhưng chưa lưu được vào mục Đã gửi. Đừng gửi lại."),
	E_RECIPIENT_SUPPRESSED: t("Cloudflare chặn địa chỉ này vì thư trước đó bị trả lại hoặc bị báo spam."),
	E_RATE_LIMIT_EXCEEDED: t("Gửi quá nhanh. Đợi một lúc rồi thử lại."),
	E_DAILY_LIMIT_EXCEEDED: t("Tài khoản Cloudflare đã hết lượt gửi hôm nay."),
	E_SENDER_DOMAIN_NOT_AVAILABLE: t("Cloudflare chưa cho domain này gửi thư. Kiểm tra ở trang Domain."),
	E_SENDER_DOMAIN_NOT_CONFIGURED: t("Domain này chưa bật Email Sending trong Cloudflare."),
	E_EMAIL_SENDING_NOT_READY: t("Cloudflare đang thiết lập domain này. Thử lại sau ít phút."),
	E_CONTENT_TOO_LARGE: t("Thư quá lớn. Bớt tệp đính kèm rồi gửi lại."),
};
function errorText(e: unknown): string {
	if (!(e instanceof ApiError)) return t("Không kết nối được. Kiểm tra mạng rồi thử lại.");
	if (e.message === "address") return t("Địa chỉ không đúng: {0}", e.detail);
	if (e.message === "file") return t("Không còn tệp {0}. Bỏ tệp này rồi đính kèm lại.", e.detail);
	return ERRORS[e.message] ?? t("Chưa gửi được: {0}", e.detail || e.message);
}

/** A window over the mail, so what is being answered stays readable. Everything typed is saved as a draft. */
export default function Composer({ draft, fresh, closeRef, onClose }: { draft: Draft; fresh: boolean; closeRef: RefObject<() => Promise<unknown>>; onClose: () => void }) {
	const { notify, refresh, ask } = useShell();
	const [text, setText] = useState<Omit<DraftText, "html" | "text">>(() => {
		const { from_address, to_list, cc_list, bcc_list, subject, quote } = draft;
		return { from_address, to_list, cc_list, bcc_list, subject, quote };
	});
	const [files, setFiles] = useState(draft.attachments);
	const [uploading, setUploading] = useState(0);
	const [senders, setSenders] = useState<Sender[] | null>(null);
	const [copies, setCopies] = useState(!!(draft.cc_list || draft.bcc_list));
	const [original, setOriginal] = useState<Email | null>(null);
	const [status, setStatus] = useState<"" | "saving" | "saved" | "failed">("");
	const [error, setError] = useState("");
	const [sending, setSending] = useState(false);
	const [over, setOver] = useState(false);
	const pick = useRef<HTMLInputElement>(null);
	const touched = useRef(false); // an untouched new draft is not worth keeping
	const dirty = useRef(false);
	const timer = useRef(0);
	const saving = useRef<Promise<unknown>>(Promise.resolve());
	const latest = useRef(text);
	latest.current = text;

	const editor = useEditor({
		extensions: [StarterKit.configure({ link: { openOnClick: false } }), Placeholder.configure({ placeholder: t("Viết thư") })],
		content: draft.html,
		autofocus: draft.mode === "reply" || draft.mode === "reply_all" ? "start" : false,
		editorProps: { attributes: { "aria-label": t("Nội dung thư"), role: "textbox", "aria-multiline": "true" } },
		onUpdate: () => changed(),
	});

	useEffect(() => void api.senders().then(setSenders, () => setError(t("Không đọc được danh sách domain gửi. Đóng rồi mở lại."))), []);
	useEffect(() => void (draft.original_id && api.email(draft.original_id).then(setOriginal, () => {})), []);

	function changed() {
		touched.current = dirty.current = true;
		clearTimeout(timer.current);
		timer.current = window.setTimeout(save, SAVE_MS);
	}
	/** One save after the other, always of what is on screen now. */
	function save(): Promise<unknown> {
		clearTimeout(timer.current);
		return (saving.current = saving.current.catch(() => {}).then(async () => {
			if (!dirty.current) return;
			dirty.current = false;
			setStatus("saving");
			try {
				await api.saveDraft(draft.id, { ...latest.current, html: editor.getHTML(), text: editor.getText({ blockSeparator: "\n\n" }) });
				setStatus("saved");
			} catch (e) {
				dirty.current = true;
				setStatus("failed");
				throw e;
			}
		}));
	}
	const set = (change: Partial<typeof text>) => {
		latest.current = { ...latest.current, ...change };
		setText(latest.current);
		changed();
	};
	useEffect(() => {
		const leaving = (e: BeforeUnloadEvent) => dirty.current && e.preventDefault();
		addEventListener("beforeunload", leaving);
		return () => { removeEventListener("beforeunload", leaving); clearTimeout(timer.current); };
	}, []);

	async function close() {
		if (fresh && !touched.current) await api.deleteDraft(draft.id).catch(() => {});
		else await save();
		onClose();
	}
	closeRef.current = close;
	const tryClose = () => close().catch(() => setError(t("Chưa lưu được thư nháp. Kiểm tra mạng rồi đóng lại.")));

	async function discard() {
		if (touched.current && (await ask({ title: t("Bỏ thư nháp này?"), text: t("Nội dung và tệp đính kèm sẽ mất."), action: t("Bỏ thư nháp"), danger: true })) === null) return;
		clearTimeout(timer.current);
		await saving.current.catch(() => {});
		api.deleteDraft(draft.id).then(onClose, () => setError(t("Chưa bỏ được thư nháp. Thử lại.")));
	}
	async function send() {
		if (sending || uploading) return;
		setError("");
		const now = latest.current; // an address typed a moment ago is only here
		if (!now.to_list.trim()) return setError(ERRORS.recipient!);
		if (!now.subject.trim() && (await ask({ title: t("Gửi thư không có tiêu đề?"), action: t("Vẫn gửi") })) === null) return;
		setSending(true);
		try {
			await save();
			await api.sendDraft(draft.id);
			notify(t("Đã gửi thư."));
			onClose();
		} catch (e) {
			setError(errorText(e));
			setSending(false);
			refresh();
		}
	}
	async function attach(list: FileList | File[]) {
		setError("");
		touched.current = true;
		await Promise.all([...list].map(async (file) => {
			setUploading((n) => n + 1);
			try {
				const added = await api.attach(draft.id, file);
				setFiles((before) => [...before, added]);
			} catch (e) {
				setError(e instanceof ApiError && e.status === 413 ? t("Không thêm được {0}: tối đa 32 tệp, tổng 18 MB.", file.name) : t("Không tải lên được {0}. Thử lại.", file.name));
			}
			setUploading((n) => n - 1);
		}));
	}

	const at = text.from_address.lastIndexOf("@");
	const [local, domain] = [text.from_address.slice(0, at), text.from_address.slice(at + 1)];
	function changeDomain(next: string) {
		const [old, sender] = [senders?.find((s) => s.domain === domain), senders?.find((s) => s.domain === next)];
		// The signature follows the domain, as long as nobody has edited it.
		const html = editor.getHTML();
		if (old?.signature && html.includes(old.signature)) editor.commands.setContent(html.replace(old.signature, () => sender?.signature ?? ""));
		else if (!old?.signature && sender?.signature) editor.commands.insertContentAt(editor.state.doc.content.size, sender.signature);
		set({ from_address: `${local && local !== old?.local ? local : (sender?.local ?? local)}@${next}` });
	}

	const state = sending ? t("Đang gửi") : status === "saving" ? t("Đang lưu") : status === "saved" ? t("Đã lưu nháp") : status === "failed" ? t("Chưa lưu được") : "";
	const attachButton = (className: string) => <IconButton label={t("Đính kèm")} className={className} icon={<PaperclipIcon size={19} />} onClick={() => pick.current!.click()} />;

	return (
		<section className="composer" role="dialog" aria-label={TITLES[draft.mode]}
			onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } else if (e.key === "Escape") tryClose(); }}
			onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }}
			onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
			onDropCapture={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); setOver(false); attach(e.dataTransfer.files); } }}>
			<header>
				<IconButton label={t("Lưu và đóng")} className="just-small" icon={<XIcon size={20} />} onClick={tryClose} />
				<h2>{TITLES[draft.mode]}</h2>
				<span className="soft" role="status">{state}</span>
				{attachButton("just-small")}
				<button type="button" className="primary send just-small" aria-label={t("Gửi")} disabled={sending || uploading > 0} onClick={send}><PaperPlaneTiltIcon size={19} weight="fill" /></button>
				<IconButton label={t("Lưu và đóng")} className="not-small" icon={<XIcon size={18} />} onClick={tryClose} />
			</header>
			<div className="sheet">
			<div className="fields">
				{draft.sending_at && <p className="warning">{t("Lần gửi trước lúc {0} chưa rõ kết quả. Hỏi người nhận trước khi gửi lại.", longTime(draft.sending_at))}</p>}
				{senders?.length === 0 && <p className="warning">{t("Chưa có domain nào của bạn bật gửi thư. Quản trị viên bật ở trang Domain.")}</p>}
				<div className="field">
					<label htmlFor="from">{t("Từ")}</label>
					<input id="from" className="local" placeholder="support" value={local} onChange={(e) => set({ from_address: `${e.target.value.trim()}@${domain}` })} />
					<span className="soft">@</span>
					<select aria-label={t("Domain gửi")} value={domain} onChange={(e) => changeDomain(e.target.value)}>
						{!senders?.some((s) => s.domain === domain) && <option value={domain}>{domain || t("Chọn domain")}{senders && domain ? t(" (chưa bật gửi)") : ""}</option>}
						{senders?.map((s) => <option key={s.domain} value={s.domain}>{s.domain}</option>)}
					</select>
				</div>
				<Recipients id="to" label={t("Tới")} value={text.to_list} onChange={(to_list) => set({ to_list })} autoFocus={draft.mode === "new" || draft.mode === "forward"}>
					{!copies && <button type="button" className="text copies" aria-label="Cc, Bcc" onClick={() => setCopies(true)}><span className="not-small">Cc, Bcc</span><CaretDownIcon className="just-small" size={14} /></button>}
				</Recipients>
				{copies && <Recipients id="cc" label="Cc" value={text.cc_list} onChange={(cc_list) => set({ cc_list })} />}
				{copies && <Recipients id="bcc" label="Bcc" value={text.bcc_list} onChange={(bcc_list) => set({ bcc_list })} />}
				<div className="field"><label htmlFor="subject">{t("Tiêu đề")}</label><input id="subject" value={text.subject} maxLength={900} onChange={(e) => set({ subject: e.target.value })} /></div>
			</div>
			<div className="writing">
				<EditorContent editor={editor} className="editor" />
				{draft.original_id !== null && (
					<details className="original">
						<summary><label onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={text.quote} onChange={(e) => set({ quote: e.target.checked })} />{t("Kèm thư gốc bên dưới")}</label><span className="link">{t("Xem")}</span></summary>
						{original ? <MailBody email={original} /> : <p className="soft">{t("Thư gốc không còn.")}</p>}
					</details>
				)}
			</div>
			{(files.length > 0 || uploading > 0) && (
				<ul className="files">
					{files.map((file) => (
						<li key={file.id}><PaperclipIcon size={16} /><span>{file.name}</span><small>{fileSize(file.size)}</small>
							<IconButton label={t("Bỏ tệp {0}", file.name)} icon={<XIcon size={14} />} onClick={() => { touched.current = true; api.detach(draft.id, file.id).then(() => setFiles((before) => before.filter((f) => f.id !== file.id)), () => setError(t("Chưa bỏ được {0}. Thử lại.", file.name))); }} />
						</li>
					))}
					{uploading > 0 && <li className="soft">{t("Đang tải lên {0} tệp", uploading)}</li>}
				</ul>
			)}
			</div>
			{error && <p className="error" role="alert">{error}</p>}
			<footer>
				<button type="button" className="primary send not-small" title="Ctrl + Enter" disabled={sending || uploading > 0} onClick={send}><PaperPlaneTiltIcon size={17} />{sending ? t("Đang gửi") : t("Gửi")}</button>
				<Toolbar editor={editor} />
				{attachButton("not-small")}
				<input ref={pick} type="file" multiple hidden onChange={(e) => { attach([...e.target.files!]); e.target.value = ""; }} />
				<IconButton label={t("Bỏ thư nháp")} icon={<TrashIcon size={18} />} onClick={discard} />
			</footer>
			{over && <div className="drop">{t("Thả tệp để đính kèm")}</div>}
		</section>
	);
}

function Recipients({ id, label, value, onChange, autoFocus, children }: { id: string; label: string; value: string; onChange: (value: string) => void; autoFocus?: boolean; children?: React.ReactNode }) {
	const list = value.split(/[,;\n]/).map((part) => part.trim()).filter(Boolean);
	const [typed, setTyped] = useState("");
	const add = (raw: string) => {
		const found = raw.split(/[,;\n\t]/).map((part) => (/<([^<>]*)>\s*$/.exec(part)?.[1] ?? part).trim().toLowerCase()).filter(Boolean);
		if (found.length) onChange([...new Set([...list, ...found])].join(", "));
		setTyped("");
	};
	const keys = (e: KeyboardEvent<HTMLInputElement>) => {
		if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "," || e.key === ";" || (e.key === " " && /^[^<]*@[^<]*$/.test(typed))) {
			e.preventDefault();
			add(typed);
		} else if (e.key === "Enter") add(typed);
		else if (e.key === "Backspace" && !typed && list.length) onChange(list.slice(0, -1).join(", "));
	};
	return (
		<div className="field">
			<label htmlFor={id}>{label}</label>
			<div className="chips" onClick={(e) => e.target === e.currentTarget && e.currentTarget.querySelector("input")!.focus()}>
				{list.map((address) => (
					<span key={address} className={`chip ${/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? "" : "wrong"}`}>{address}
						<button type="button" aria-label={t("Bỏ {0}", address)} onClick={() => onChange(list.filter((a) => a !== address).join(", "))}><XIcon size={12} /></button>
					</span>
				))}
				<input id={id} type="text" inputMode="email" autoComplete="off" autoCapitalize="off" spellCheck={false} autoFocus={autoFocus} value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={keys} onBlur={() => add(typed)}
					onPaste={(e) => { const pasted = e.clipboardData.getData("text"); if (/[,;\n@]/.test(pasted)) { e.preventDefault(); add(typed + pasted); } }} />
			</div>
			{children}
		</div>
	);
}

function Toolbar({ editor }: { editor: Editor }) {
	const { ask } = useShell();
	const on = useEditorState({
		editor,
		selector: ({ editor: e }) => ({
			bold: e.isActive("bold"), italic: e.isActive("italic"), underline: e.isActive("underline"), strike: e.isActive("strike"),
			bulletList: e.isActive("bulletList"), orderedList: e.isActive("orderedList"), blockquote: e.isActive("blockquote"), link: e.isActive("link"),
			undo: e.can().undo(), redo: e.can().redo(),
		}),
	});
	const button = (label: string, icon: React.ReactNode, run: () => void, pressed?: boolean, disabled = false) => (
		<button type="button" className="icon" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={run}>{icon}</button>
	);
	const chain = () => editor.chain().focus();
	async function link() {
		if (on.link) return void chain().extendMarkRange("link").unsetLink().run();
		const url = await ask({ title: t("Địa chỉ liên kết"), action: t("Chèn liên kết"), input: "https://", maxLength: 2000 });
		if (!url || url === "https://") return;
		const href = /^(?:https?:|mailto:)/i.test(url) ? url : `https://${url}`;
		if (editor.state.selection.empty) chain().insertContent({ type: "text", text: url, marks: [{ type: "link", attrs: { href } }] }).run();
		else chain().setLink({ href }).run();
	}
	return (
		<div className="format" role="toolbar" aria-label={t("Định dạng")}>
			{button(t("Đậm"), <TextBIcon size={17} />, () => chain().toggleBold().run(), on.bold)}
			{button(t("Nghiêng"), <TextItalicIcon size={17} />, () => chain().toggleItalic().run(), on.italic)}
			{button(t("Gạch chân"), <TextUnderlineIcon size={17} />, () => chain().toggleUnderline().run(), on.underline)}
			{button(t("Gạch ngang chữ"), <TextStrikethroughIcon size={17} />, () => chain().toggleStrike().run(), on.strike)}
			<span className="rule" />
			{button(t("Danh sách"), <ListBulletsIcon size={17} />, () => chain().toggleBulletList().run(), on.bulletList)}
			{button(t("Danh sách số"), <ListNumbersIcon size={17} />, () => chain().toggleOrderedList().run(), on.orderedList)}
			{button(t("Trích dẫn"), <QuotesIcon size={17} />, () => chain().toggleBlockquote().run(), on.blockquote)}
			{button(on.link ? t("Bỏ liên kết") : t("Liên kết"), <LinkSimpleIcon size={17} />, link, on.link)}
			{button(t("Đường kẻ"), <MinusIcon size={17} />, () => chain().setHorizontalRule().run())}
			<span className="rule" />
			{button(t("Hoàn tác"), <ArrowCounterClockwiseIcon size={17} />, () => chain().undo().run(), undefined, !on.undo)}
			{button(t("Làm lại"), <ArrowClockwiseIcon size={17} />, () => chain().redo().run(), undefined, !on.redo)}
		</div>
	);
}
