import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { AddressTags } from "./AddressTags";
import { api } from "./api";
import { CONFIG } from "./config";
import { COLOURS } from "./domainStyle";
import { type GmailFilter, readGmail } from "./gmail";
import { t } from "./i18n";
import { go, inDash, rulesPath } from "./router";
import { Guide, spoken } from "./RuleHelp";
import { placeName, shortTime, useShell } from "./shell";
import { newLabel } from "./Sort";
import { ApiError, type RuleInput, type RulePreview, type RuleRow, type SenderRow } from "./types";

const EMPTY: RuleInput = { from_text: "", to_text: "", subject_text: "", words: "", has_file: false, folder: null, label_id: null, category: null, star: false, mark_read: false, enabled: true };
const ERRORS: Record<string, string> = {
	condition: t("Điền ít nhất một điều kiện không phải loại trừ, nếu không quy tắc sẽ bắt gần như mọi thư."),
	long: t("Quá nhiều từ. Mỗi quy tắc nhận tối đa 50 từ hoặc cụm từ."),
	action: t("Chọn ít nhất một việc cần làm."),
	label: t("Nhãn này không còn. Chọn nhãn khác."),
	category: t("Nhóm này không còn. Chọn nhóm khác."),
	many: t("Đã đủ 100 quy tắc. Xoá bớt rồi thêm."),
};
const input = ({ id, ...rule }: RuleRow): RuleInput => ({ ...rule, has_file: !!rule.has_file, star: !!rule.star, mark_read: !!rule.mark_read, enabled: !!rule.enabled });

/** /rules?from=&to=&subject=&words= opens a new rule with these conditions. */
export function Rules() {
	const { labels, kinds, refresh, notify, ask } = useShell();
	const [rules, setRules] = useState<RuleRow[] | null>(null);
	const [error, setError] = useState(false);
	const [editing, setEditing] = useState<{ id: number | null; rule: RuleInput } | null>(() => {
		const given = new URLSearchParams(location.search);
		const rule = { ...EMPTY, from_text: given.get("from") ?? "", to_text: given.get("to") ?? "", subject_text: given.get("subject") ?? "", words: given.get("words") ?? "", has_file: given.has("files") };
		return given.size > Number(inDash()) ? { id: null, rule } : null;
	});
	const [running, setRunning] = useState("");
	const load = () => api.rules().then((list) => { setRules(list); setError(false); }, () => setError(true));
	useEffect(() => void load(), []);

	const failed = () => notify(t("Chưa làm được. Kiểm tra mạng rồi thử lại."));
	const run = (id: number) => api.runRule(id).then(({ count }) => { refresh(); notify(count ? t("Đã áp dụng cho {0} thư trong Hộp thư đến.", count) : t("Không có thư nào trong Hộp thư đến khớp quy tắc.")); }, failed);
	/** Every rule, or only these, on the inbox, with the same outcome as for new mail (the order: src/rules.ts). */
	async function runAll(before = "", only?: number[]) {
		const list = (await api.rules()).filter((rule) => rule.enabled && (!only || only.includes(rule.id)));
		const steps = [...list.map((rule) => [rule.id, "sort"] as const), ...list.toReversed().filter((rule) => rule.folder).map((rule) => [rule.id, "move"] as const)];
		try {
			for (const [i, [id, part]] of steps.entries()) {
				setRunning(t("Đang áp dụng {0}/{1}", i + 1, steps.length));
				await api.runRule(id, part);
			}
			notify(t("{0}Đã áp dụng {1} quy tắc cho Hộp thư đến.", before, list.length));
		} catch {
			notify(t("{0}Chưa áp dụng hết. Kiểm tra mạng rồi bấm Chạy tất cả.", before));
		}
		setRunning("");
		refresh();
	}
	function saved(count: number, apply: number[]) {
		close();
		load();
		const said = count > 1 ? t("Đã lưu {0} quy tắc. ", count) : t("Đã lưu quy tắc.");
		if (apply.length > 1) runAll(said, apply);
		else if (apply.length) run(apply[0]!);
		else notify(said);
	}
	async function remove(rule: RuleRow) {
		if ((await ask({ title: t("Xoá quy tắc này?"), text: t("Thư đã sắp xếp giữ nguyên chỗ, thư mới không theo quy tắc này nữa."), action: t("Xoá quy tắc"), danger: true })) === null) return;
		api.deleteRule(rule.id).then(load, failed);
	}
	const close = () => { setEditing(null); go(rulesPath(), true); };

	const conditions = (rule: RuleRow) => ([[t("Từ"), rule.from_text], [t("Tới"), rule.to_text], [t("Tiêu đề có"), rule.subject_text], [t("Có từ"), rule.words]] as const).filter(([, text]) => text);
	const actions = (rule: RuleRow): ReactNode[] => {
		const label = labels.find((l) => l.id === rule.label_id);
		return [
			label && <>{t("Gắn nhãn")} <span className="label" style={{ "--slot": label.color } as React.CSSProperties}>{label.name}</span></>,
			rule.folder && (rule.folder === "archive" ? t("Bỏ qua Hộp thư đến") : t("Chuyển vào {0}", placeName(rule.folder, labels))),
			rule.category && t("Xếp vào {0}", kinds.find((k) => k.key === rule.category)?.name ?? t("nhóm")),
			!!rule.star && t("Gắn sao"),
			!!rule.mark_read && t("Đánh dấu đã đọc"),
		].filter(Boolean);
	};

	return (
		<main className="page">
			<div className="head">
				<h1>{CONFIG.section ? <>{t("Quy tắc cho")} {inDash() ? t("thư {section}") : t("thư {app}")}</> : t("Quy tắc")}</h1>
				{!editing && (
					<div className="actions">
						{(rules?.length ?? 0) > 1 && <button disabled={!!running} onClick={() => runAll()}>{running || t("Chạy tất cả")}</button>}
						<button className="primary" onClick={() => setEditing({ id: null, rule: EMPTY })}>{t("Thêm quy tắc")}</button>
					</div>
				)}
			</div>
			<p className="soft intro">{t("Thư mới tự vào đúng nhãn hoặc nhóm. Quy tắc áp dụng cho mọi domain của mục này và mọi người dùng, chạy từ trên xuống.")}{CONFIG.section && t(" Mục {app} và mục {section} có quy tắc riêng, chuyển ở đầu menu.")}</p>
			{rules && <Guide open={rules.length === 0} onUse={(rule) => setEditing({ id: null, rule: { ...EMPTY, ...rule } })} />}
			{error && <p className="note bad" role="alert">{t("Không tải được quy tắc. Tải lại trang để thử lại.")}</p>}
			{editing && <RuleForm key={editing.id ?? JSON.stringify(editing.rule)} {...editing} rules={rules ?? []} onClose={close} onSaved={saved} />}
			{rules?.length === 0 && !editing && <p className="note">{t("Chưa có quy tắc. Chọn một mẫu ở trên, hoặc bấm Thêm quy tắc rồi dán bộ lọc từ Gmail.")}</p>}
			<ul className="rules">
				{rules?.map((rule) => (
					<li key={rule.id} className={rule.enabled ? "" : "off"}>
						<label className="switch"><input type="checkbox" role="switch" aria-label={t("Bật quy tắc")} checked={!!rule.enabled} onChange={(e) => api.saveRule(rule.id, { ...input(rule), enabled: e.target.checked }).then(load, failed)} /></label>
						<div className="says">
							<p>{conditions(rule).map(([name, text]) => <span key={name}>{name} <b>{spoken(text)}</b></span>)}{!!rule.has_file && <span>{t("Có tệp đính kèm")}</span>}</p>
							<p className="soft">{actions(rule).length ? actions(rule).map((action, i) => <span key={i}>{action}</span>) : t("Không còn việc gì để làm: nhãn đã bị xoá")}</p>
						</div>
						<div className="actions">
							<button onClick={() => run(rule.id)} title={t("Áp dụng cho thư đang có trong Hộp thư đến")}>{t("Chạy ngay")}</button>
							<button onClick={() => setEditing({ id: rule.id, rule: input(rule) })}>{t("Sửa")}</button>
							<button onClick={() => remove(rule)}>{t("Xoá")}</button>
						</div>
					</li>
				))}
			</ul>
			<Learned />
		</main>
	);
}

/** The senders whose category someone corrected on a mail. */
function Learned() {
	const { kinds, refresh, notify } = useShell();
	const [senders, setSenders] = useState<SenderRow[] | null>(null);
	const load = () => api.learned().then(setSenders, () => notify(t("Không tải được người gửi đã xếp nhóm. Tải lại trang để thử lại.")));
	useEffect(() => void load(), []);
	const run = (doing: Promise<void>, done: string) => doing.then(() => { load(); refresh(); notify(done); }, () => notify(t("Chưa làm được. Kiểm tra mạng rồi thử lại.")));
	return (
		<section className="learned">
			<h2>{t("Người gửi đã xếp nhóm")}</h2>
			<p className="soft intro">{t("Tự lưu khi bạn đổi nhóm của một thư. Đổi ở đây thì thư cũ của người gửi đó đổi theo. Xoá thì thư mới được phân loại tự động trở lại. Quy tắc ở trên được ưu tiên hơn.")}</p>
			{senders?.length === 0 && <p className="note">{t("Chưa có người gửi nào. Mở một thư bị xếp nhầm, bấm tên nhóm dưới tiêu đề rồi chọn nhóm đúng.")}</p>}
			<ul className="rules">
				{senders?.map((sender) => (
					<li key={`${sender.from_address} ${sender.domain}`}>
						<div className="says"><p><b>{sender.from_address}</b></p><p className="soft">{sender.domain ? t("Thư tới {0}", sender.domain) : t("Mọi domain")}</p></div>
						<div className="actions">
							<select aria-label={t("Nhóm của {0}", sender.from_address)} value={sender.category} onChange={(e) => run(api.saveLearned({ ...sender, category: e.target.value }), t("Đã đổi nhóm của người gửi này."))}>
								{kinds.map((kind) => <option key={kind.key} value={kind.key}>{kind.name}</option>)}
								<option value="">{t("Không thuộc nhóm nào")}</option>
							</select>
							<button onClick={() => run(api.deleteLearned(sender), t("Đã xoá. Thư mới của người gửi này được phân loại tự động."))}>{t("Xoá")}</button>
						</div>
					</li>
				))}
			</ul>
		</section>
	);
}

/** onSaved: how many were saved (several filters pasted from Gmail come one after the other), and which to run on the inbox. */
function RuleForm({ id, rule, rules, onClose, onSaved }: { id: number | null; rule: RuleInput; rules: RuleRow[]; onClose: () => void; onSaved: (count: number, apply: number[]) => void }) {
	const shell = useShell();
	const { labels, kinds } = shell;
	const [draft, setDraft] = useState(rule);
	const [apply, setApply] = useState(id === null);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [found, setFound] = useState<RulePreview | null>(null);
	const [pasted, setPasted] = useState("");
	const [filters, setFilters] = useState<GmailFilter[]>([]);
	const [step, setStep] = useState(0);
	/** A label of Gmail that is not here yet: made when the rule is saved. */
	const [fresh, setFresh] = useState<string | null>(null);
	const made = useRef(new Map<string, number>());
	const done = useRef({ count: 0, apply: [] as number[] });
	const top = useRef<HTMLFormElement>(null);
	const filter = filters[step];
	/** Opened with conditions, from a mail or a search: what they fit is shown at once. */
	const given = id === null && !!(rule.from_text || rule.to_text || rule.subject_text || rule.words || rule.has_file);
	const more = step < filters.length - 1;
	const set = (change: Partial<RuleInput>) => { setDraft((before) => ({ ...before, ...change })); setFound(null); };
	const said = (e: unknown, other: string) => setError((e instanceof ApiError && ERRORS[e.message]) || other);
	const preview = () => { setError(""); api.previewRule(draft).then(setFound, (e) => said(e, t("Chưa xem thử được. Thử lại sau ít phút."))); };
	useEffect(() => { if (given) preview(); }, []);
	function fill(list: GmailFilter[], at: number) {
		setFilters(list);
		setStep(at);
		setError("");
		const next = list[at];
		if (!next) return;
		const { from_text, to_text, subject_text, words, has_file, folder, star, mark_read, label } = next;
		const label_id = label ? made.current.get(label.toLowerCase()) ?? labels.find((l) => l.name.toLowerCase() === label.toLowerCase())?.id ?? null : null;
		setFresh(label && !label_id ? label : null);
		set({ ...EMPTY, from_text, to_text, subject_text, words, has_file, folder, star, mark_read, label_id, category: kinds.find((k) => k.key === next.category)?.key ?? null });
	}
	const finish = () => (done.current.count ? onSaved(done.current.count, done.current.apply) : onClose());
	function forward() {
		if (!more) return finish();
		fill(filters, step + 1);
		top.current?.scrollIntoView({ block: "start" });
	}
	const same = !!filter && rules.some((r) => (["from_text", "to_text", "subject_text", "words", "folder", "label_id", "category"] as const).every((key) => r[key] === draft[key]) && (["has_file", "star", "mark_read"] as const).every((key) => !!r[key] === draft[key]));
	async function submit(event: FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			let { label_id } = draft;
			if (fresh && !label_id) {
				label_id = made.current.get(fresh.toLowerCase()) ?? (await api.addLabel(fresh, COLOURS[labels.length % COLOURS.length]!)).id;
				made.current.set(fresh.toLowerCase(), label_id);
				shell.refresh();
			}
			const saved = await api.saveRule(id, { ...draft, label_id });
			done.current.count++;
			if (apply && draft.enabled) done.current.apply.push(id ?? saved!.id);
			forward();
		} catch (e) {
			said(e, t("Chưa lưu được. Thử lại sau ít phút."));
		}
		setBusy(false);
	}
	return (
		<form ref={top} className="form rule-form" onSubmit={submit}>
			{id === null && !given && (
				<div className="gmail">
					<label htmlFor="gmail">{t("Có sẵn bộ lọc trên Gmail? Dán vào đây để tự điền các ô bên dưới")}</label>
					<textarea id="gmail" rows={3} value={pasted} placeholder={'Matches: from:(reports@example.com) weekly report\nDo this: Apply label "Reports"'} onChange={(e) => { setPasted(e.target.value); fill(readGmail(e.target.value), 0); }} />
					{!pasted.trim() ? <p className="soft">{t("Trong Gmail tiếng Anh: Settings, See all settings, Filters and Blocked Addresses. Chép từ chữ “Matches:” tới hết dòng “Do this:”. Dán nhiều bộ lọc một lần cũng được.")}</p>
						: !filter ? <p className="bad" role="alert">{t("Không thấy bộ lọc nào. Phần dán phải có “Matches:” và “Do this:”.")}</p>
						: (
							<div role="status">
								<p><b>{filters.length > 1 ? t("Bộ lọc {0}/{1}: đã điền bên dưới.", step + 1, filters.length) : t("Đã điền bên dưới.")}</b> {t("Xem lại, chỉnh nếu cần rồi lưu.")}</p>
								{filters.length > 1 && <p className="soft">{filter.matches}</p>}
								{filter.problem && <p className="bad">{t("{0} Điền tay phần còn thiếu.", filter.problem)}</p>}
								{same && <p className="bad">{t("Đã có quy tắc giống hệt. Lưu nữa sẽ bị trùng.")}</p>}
								{filter.left.length > 0 && <p className="soft">{t("Không mang sang: {0}.", filter.left.join(", "))}</p>}
							</div>
						)}
				</div>
			)}
			<fieldset>
				<legend>{t("Khi thư khớp mọi ô đã điền")}</legend>
				<AddressTags side="from" label={t("Người gửi có")} hint={t("Gõ domain hoặc địa chỉ rồi Enter")} value={draft.from_text} onChange={(from_text) => set({ from_text })} />
				<AddressTags side="to" label={t("Người nhận có")} hint={t("Gõ domain của bạn hoặc support@ rồi Enter")} value={draft.to_text} onChange={(to_text) => set({ to_text })} />
				<AddressTags side="subject" label={t("Tiêu đề có")} hint={t("Gõ từ hoặc cụm từ rồi Enter")} value={draft.subject_text} onChange={(subject_text) => set({ subject_text })} />
				<AddressTags side="words" label={t("Nội dung có")} hint={t("Gõ từ hoặc cụm từ rồi Enter")} value={draft.words} onChange={(words) => set({ words })} />
				<p className="soft">{t("Mỗi ô chỉ cần khớp một thẻ. Trong một thẻ,")} <code>inform + act</code> {t("là phải có cả hai,")} <code>"act"</code> {t("là đúng nguyên từ,")} <code>-act</code> {t("là loại trừ.")}</p>
				<label className="choice"><input type="checkbox" checked={draft.has_file} onChange={(e) => set({ has_file: e.target.checked })} />{t("Có tệp đính kèm")}</label>
				<button type="button" onClick={preview}>{t("Xem thử thư khớp")}</button>
				{found && (
					<div className="fits" role="status">
						<b>{found.count ? t("{0} thư trong Hộp thư đến khớp", found.count) : t("Chưa có thư nào trong Hộp thư đến khớp")}</b>
						<ul>{found.emails.map((email) => <li key={email.id}><span>{email.subject || t("Không có tiêu đề")}</span> <span className="soft">{email.from_address}, {shortTime(email.received_at)}</span></li>)}</ul>
					</div>
				)}
			</fieldset>
			<fieldset>
				<legend>{t("Thì làm")}</legend>
				<label>{t("Gắn nhãn")}
					<select value={draft.label_id ?? (fresh ? "new" : "")} onChange={(e) => { if (e.target.value !== "new") setFresh(null); set({ label_id: Number(e.target.value) || null }); }}>
						<option value="">{t("Không gắn")}</option>
						{fresh && <option value="new">{t("{0} (nhãn mới, tạo khi lưu)", fresh)}</option>}
						{labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
					</select>
				</label>
				<button type="button" className="text" onClick={() => newLabel(shell).then((label) => label && set({ label_id: label.id }))}>{t("Tạo nhãn mới")}</button>
				<label>{t("Thư mới nằm ở đâu")}
					<select value={draft.folder ?? ""} onChange={(e) => set({ folder: e.target.value || null })}>
						<option value="">{t("Hộp thư đến")}</option>
						<option value="archive">{t("Bỏ qua Hộp thư đến, chỉ xem ở nhãn và Lưu trữ")}</option>
						{["spam", "trash"].map((f) => <option key={f} value={f}>{placeName(f, labels)}</option>)}
					</select>
				</label>
				<label>{t("Xếp vào nhóm")}
					<select value={draft.category ?? ""} onChange={(e) => set({ category: e.target.value || null })}>
						<option value="">{t("Tự động")}</option>
						{kinds.map(({ key, name }) => <option key={key} value={key}>{name}</option>)}
					</select>
				</label>
				<label className="choice"><input type="checkbox" checked={draft.star} onChange={(e) => set({ star: e.target.checked })} />{t("Gắn sao")}</label>
				<label className="choice"><input type="checkbox" checked={draft.mark_read} onChange={(e) => set({ mark_read: e.target.checked })} />{t("Đánh dấu đã đọc")}</label>
			</fieldset>
			{error && <p className="bad" role="alert">{error}</p>}
			<div className="actions">
				<label className="choice grow"><input type="checkbox" checked={apply} onChange={(e) => setApply(e.target.checked)} />{t("Áp dụng cả cho thư đang có trong Hộp thư đến")}</label>
				<button type="button" onClick={finish}>{filters.length > 1 ? t("Dừng ở đây") : t("Huỷ")}</button>
				{more && <button type="button" disabled={busy} onClick={forward}>{t("Bỏ qua")}</button>}
				<button className="primary" disabled={busy}>{more ? t("Lưu, sang bộ lọc tiếp") : t("Lưu quy tắc")}</button>
			</div>
		</form>
	);
}
