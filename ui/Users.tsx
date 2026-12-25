import { type FormEvent, useEffect, useState } from "react";
import { api } from "./api";
import { CONFIG } from "./config";
import { domainStyle } from "./domainStyle";
import { t } from "./i18n";
import { touch } from "./phone";
import { LabelIcon } from "./Sort";
import { ApiError, type Label, type Role, type UserInput, type UserRow } from "./types";

const ROLES: Record<Role, [string, string]> = {
	domains: [t("Theo domain và nhãn"), t("Chỉ đọc thư của domain được chọn, và thư có nhãn được chọn")],
	labels: [t("Mọi domain, chỉ nhãn được chọn"), t("Chỉ đọc thư có nhãn được chọn, của tất cả domain")],
	all: [t("Mọi domain"), t("Đọc thư của tất cả domain")],
	admin: [t("Quản trị"), t("Đọc và gửi tất cả thư, quản lý người dùng và domain")],
};
const EMPTY: UserInput = { email: "", name: "", role: "domains", domains: [], labels: [], disabled: false, canSend: false };

export function Users({ me }: { me: string }) {
	const [users, setUsers] = useState<UserRow[]>([]);
	const [known, setKnown] = useState<string[]>([]);
	const [labels, setLabels] = useState<Choice[]>([]);
	const [editing, setEditing] = useState<{ id: number | null; user: UserInput } | null>(null);
	const [error, setError] = useState("");
	const [handover, setHandover] = useState<{ email: string; password: string } | null>(null);

	const load = () => api.users().then(setUsers, () => setError(t("Không tải được danh sách. Tải lại trang để thử lại.")));
	useEffect(() => {
		load();
		api.domains().then((list) => setKnown(list.map((d) => d.domain)), () => {});
		Promise.all((CONFIG.section ? [false, true] : [false]).map(async (dash) => (await api.folders(dash, "")).labels.map((label) => ({ ...label, dash })))).then((both) => setLabels(both.flat()), () => setError(t("Không tải được danh sách. Tải lại trang để thử lại.")));
	}, []);
	const domains = [...new Set([...known, ...users.flatMap((u) => u.domains)])].sort();

	return (
		<main className="page">
			<div className="head">
				<h1>{t("Người dùng")}</h1>
				<button className="primary" onClick={() => setEditing({ id: null, user: EMPTY })}>{t("Thêm người dùng")}</button>
			</div>
			{error && <p className="note bad" role="alert">{error}</p>}
			{handover && (
				<div className="handover" role="status">
					<p>{t("Mật khẩu tạm của")} <b>{handover.email}</b>{t(". Chỉ hiện một lần, người nhận phải đổi khi đăng nhập lần đầu.")}</p>
					<output>{handover.password}</output>
					<button onClick={() => navigator.clipboard.writeText(handover.password)}>{t("Chép mật khẩu")}</button>
					<button onClick={() => setHandover(null)}>{t("Đóng")}</button>
				</div>
			)}
			{editing && (
				<UserForm key={editing.id ?? "new"} id={editing.id} user={editing.user} self={editing.user.email === me} domains={domains} labels={labels} onClose={() => setEditing(null)} onSaved={(email, password) => { setEditing(null); setHandover(password ? { email, password } : null); load(); }} />
			)}
			<ul className="people">
				{users.map((user) => (
					<li key={user.id} className={user.disabled ? "off" : ""}>
						<div>
							<b>{user.name}</b>
							<span>{user.email}</span>
							{!user.disabled && user.role !== "admin" && !user.canSend && <span>{t("Chỉ đọc, không gửi")}</span>}
						</div>
						<div className="reads">
							{user.disabled ? t("Đã khoá") : user.role === "admin" || user.role === "all" ? ROLES[user.role][0] : user.role === "labels" ? (
								<>
									{user.labels.length ? t("Mọi domain") : t("Chưa có nhãn nào")}
									{labels.filter((label) => user.labels.includes(label.id)).map((label) => <LabelName key={label.id} label={label} />)}
								</>
							) : user.domains.length + user.labels.length === 0 ? t("Chưa có domain hay nhãn nào") : (
								<>
									{user.domains.map((d) => <span key={d} className="tag" style={domainStyle(d)}>{d}</span>)}
									{labels.filter((label) => user.labels.includes(label.id)).map((label) => <LabelName key={label.id} label={label} />)}
								</>
							)}
						</div>
						<button onClick={() => setEditing({ id: user.id, user })}>{t("Sửa")}</button>
					</li>
				))}
			</ul>
		</main>
	);
}

type Choice = Label & { dash: boolean };
const LabelName = ({ label }: { label: Choice }) => <span className="label-name"><LabelIcon color={label.color} />{label.name}{label.dash && <small>{CONFIG.section}</small>}</span>;

function UserForm({ id, user, self, domains, labels, onClose, onSaved }: { id: number | null; user: UserInput; self: boolean; domains: string[]; labels: Choice[]; onClose: () => void; onSaved: (email: string, password?: string) => void }) {
	const [input, setInput] = useState<UserInput>({ email: user.email, name: user.name, role: user.role, domains: user.domains, labels: user.labels, disabled: user.disabled, canSend: user.canSend });
	const [extra, setExtra] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const set = (change: Partial<UserInput>) => setInput((before) => ({ ...before, ...change }));
	const shown = [...new Set([...domains, ...input.domains])].sort();

	async function run(action: () => Promise<{ password: string } | void>) {
		setBusy(true);
		setError("");
		try {
			const answer = await action();
			onSaved(input.email.trim().toLowerCase(), answer?.password);
		} catch (e) {
			const status = e instanceof ApiError ? e.status : 0;
			setError(status === 409 ? t("Email này đã có trong danh sách.") : status === 400 ? t("Kiểm tra lại email, tên và domain.") : t("Chưa lưu được. Thử lại sau ít phút."));
			setBusy(false);
		}
	}
	function submit(event: FormEvent) {
		event.preventDefault();
		run(() => api.saveUser(id, { ...input, email: input.email.trim().toLowerCase(), name: input.name.trim() }));
	}
	function addDomain() {
		const domain = extra.trim().toLowerCase();
		if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return setError(t("Nhập domain dạng tenshop.com."));
		setError("");
		set({ domains: [...new Set([...input.domains, domain])] });
		setExtra("");
	}

	return (
		<form className="form" onSubmit={submit}>
			<h2>{id === null ? t("Thêm người dùng") : t("Sửa {0}", user.name)}</h2>
			<label>{t("Email đăng nhập")}<input type="email" required autoFocus={!touch} value={input.email} onChange={(e) => set({ email: e.target.value })} /></label>
			<label>{t("Tên")}<input required maxLength={100} value={input.name} onChange={(e) => set({ name: e.target.value })} /></label>
			<fieldset>
				<legend>{t("Quyền đọc thư")}</legend>
				{(Object.keys(ROLES) as Role[]).map((role) => (
					<label key={role} className="choice">
						<input type="radio" name="role" disabled={self} checked={input.role === role} onChange={() => set({ role })} />
						<span><b>{ROLES[role][0]}</b>{ROLES[role][1]}</span>
					</label>
				))}
			</fieldset>
			{input.role === "domains" && (
				<fieldset>
					<legend>{t("Domain được đọc")}</legend>
					<div className="domains">
						{shown.map((domain) => (
							<label key={domain} className="choice" style={domainStyle(domain)}>
								<input type="checkbox" checked={input.domains.includes(domain)} onChange={(e) => set({ domains: e.target.checked ? [...input.domains, domain] : input.domains.filter((d) => d !== domain) })} />
								<span className="tag">{domain}</span>
							</label>
						))}
					</div>
					<div className="add">
						<input aria-label={t("Domain khác")} placeholder={t("Domain chưa có thư, ví dụ tenshop.com")} value={extra} onChange={(e) => setExtra(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addDomain(); } }} />
						<button type="button" onClick={addDomain}>{t("Thêm domain")}</button>
					</div>
				</fieldset>
			)}
			{(input.role === "labels" || (input.role === "domains" && labels.length > 0)) && (
				<fieldset>
					<legend>{t("Nhãn được đọc")}</legend>
					<p className="soft">{input.role === "labels" ? t("Chỉ thấy thư có nhãn được chọn, thư khác ẩn hết. Không chọn nhãn nào thì không thấy thư nào.") : t("Đọc thêm mọi thư có nhãn này, kể cả của domain không chọn ở trên.")}</p>
					<div className="domains">
						{labels.map((label) => (
							<label key={label.id} className="choice">
								<input type="checkbox" checked={input.labels.includes(label.id)} onChange={(e) => set({ labels: e.target.checked ? [...input.labels, label.id] : input.labels.filter((other) => other !== label.id) })} />
								<LabelName label={label} />
							</label>
						))}
					</div>
				</fieldset>
			)}
			{input.role !== "admin" && <label className="choice"><input type="checkbox" checked={input.canSend} onChange={(e) => set({ canSend: e.target.checked })} /><span><b>{t("Được gửi thư")}</b>{input.role === "domains" ? t("Soạn, trả lời, chuyển tiếp từ các domain được chọn. Thư chỉ thấy nhờ nhãn thì đọc được, không trả lời được.") : t("Soạn, trả lời, chuyển tiếp từ mọi domain")}</span></label>}
			{!self && <label className="choice"><input type="checkbox" checked={input.disabled} onChange={(e) => set({ disabled: e.target.checked })} /><span><b>{t("Khoá người này")}</b>{t("Không đọc được thư nữa, có hiệu lực ngay")}</span></label>}
			{error && <p className="note bad" role="alert">{error}</p>}
			<div className="actions">
				<button className="primary" disabled={busy}>{id === null ? t("Thêm người dùng") : t("Lưu thay đổi")}</button>
				<button type="button" onClick={onClose}>{t("Huỷ")}</button>
				{id !== null && !self && <button type="button" disabled={busy} onClick={() => run(() => api.resetPassword(id))}>{t("Cấp mật khẩu tạm")}</button>}
				{id !== null && !self && (confirming
					? <button type="button" className="danger" disabled={busy} onClick={() => run(() => api.deleteUser(id))}>{t("Xoá hẳn {0}", user.name)}</button>
					: <button type="button" className="danger" onClick={() => setConfirming(true)}>{t("Xoá người dùng")}</button>)}
			</div>
		</form>
	);
}
