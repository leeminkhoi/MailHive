import { type FormEvent, useEffect, useState } from "react";
import { api } from "./api";
import { CONFIG } from "./config";
import { t } from "./i18n";
import { type Look, look, setLook } from "./look";
import { disablePush, enablePush, pushState, type PushState, setWanted, type Wanted, wanted } from "./push";
import { go, rulesPath } from "./router";
import { useShell } from "./shell";
import { ApiError, type Me } from "./types";

/** One choice out of a few, side by side. */
function Pick({ name, title, hint, value, options, onPick }: { name: string; title: string; hint?: string; value: string; options: [string, string][]; onPick: (value: string) => void }) {
	return (
		<fieldset className="setting">
			<legend>{title}</legend>
			<div className="options">
				{options.map(([id, label]) => <label key={id}><input type="radio" name={name} checked={value === id} onChange={() => onPick(id)} />{label}</label>)}
			</div>
			{hint && <p className="soft">{hint}</p>}
		</fieldset>
	);
}

function Account({ onMe }: { onMe: (me: Me) => void }) {
	const { me, notify } = useShell();
	const [name, setName] = useState(me.name);
	const [email, setEmail] = useState(me.email);
	const [password, setPassword] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const moved = email.trim().toLowerCase() !== me.email;
	async function submit(event: FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			const saved = await api.saveMe({ name, email, password });
			onMe(saved);
			setName(saved.name);
			setEmail(saved.email);
			setPassword("");
			notify(t("Đã lưu thông tin của bạn."));
		} catch (e) {
			const errors: Record<number, string> = { 400: t("Kiểm tra lại tên và email."), 403: t("Mật khẩu hiện tại không đúng."), 409: t("Email này đã có người dùng."), 429: t("Thử quá nhiều lần. Đợi 1 phút rồi thử lại.") };
			setError((e instanceof ApiError && errors[e.status]) || t("Chưa lưu được. Thử lại sau ít phút."));
		}
		setBusy(false);
	}
	return (
		<section className="settings">
			<h2>{t("Tài khoản")}</h2>
			<form onSubmit={submit}>
				<label>{t("Tên hiển thị")}<input required maxLength={100} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></label>
				<label>{t("Email đăng nhập")}<input type="email" required maxLength={254} autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
				{moved && <label>{t("Mật khẩu hiện tại, để đổi email đăng nhập")}<input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>}
				{error && <p className="bad" role="alert">{error}</p>}
				<div className="actions">
					<button className="primary" disabled={busy || (!moved && name.trim() === me.name)}>{t("Lưu thay đổi")}</button>
					<button type="button" onClick={() => go("/password")}>{t("Đổi mật khẩu")}</button>
				</div>
			</form>
			<p className="soft">{t("Chỉ bạn và quản trị viên thấy. Tên người gửi trên thư gửi khách đặt theo từng domain, ở trang Domain.")}</p>
		</section>
	);
}

function Notifications() {
	const { notify } = useShell();
	const [state, setState] = useState<PushState | null>(null);
	const [want, setWant] = useState(wanted);
	const [busy, setBusy] = useState(false);
	useEffect(() => void pushState().then(setState), []);
	async function run(action: () => Promise<unknown>) {
		setBusy(true);
		try {
			await action();
		} catch {
			notify(t("Chưa làm được. Kiểm tra mạng rồi thử lại."));
		}
		setState(await pushState());
		setBusy(false);
	}
	const change = (next: Wanted) => { setWant(next); run(() => setWanted(next)); };
	return (
		<section className="settings">
			<h2>{t("Thông báo thư mới")}</h2>
			{state === "unsupported" && <p>{t("Trình duyệt này chưa hỗ trợ. Trên iPhone: mở bằng Safari, bấm Chia sẻ, Thêm vào MH chính, rồi mở {app} từ màn hình chính.")}</p>}
			{state === "blocked" && <p className="bad">{t("Trình duyệt đang chặn thông báo của trang này. Bấm biểu tượng cạnh thanh địa chỉ, cho phép Thông báo, rồi tải lại trang.")}</p>}
			{(state === "off" || state === "on") && (
				<label className="choice switch-line"><span className="switch"><input type="checkbox" role="switch" disabled={busy} checked={state === "on"} onChange={(e) => run(e.target.checked ? enablePush : disablePush)} /></span><span><b>{t("Bật thông báo trên máy này")}</b>{t("Báo khi có thư mới vào Hộp thư đến, kể cả khi đã đóng {app}. Trên máy tính, trình duyệt phải đang chạy.")}</span></label>
			)}
			{state === "on" && (
				<>
					{CONFIG.section && <Pick name="push-section" title={t("Báo thư ở mục")} value={want.section} options={[["", t("Cả hai")], ["mail", CONFIG.app], ["dash", CONFIG.section]]} onPick={(section) => change({ ...want, section: section as Wanted["section"] })} />}
					<Pick name="push-people" title={t("Loại thư")} hint={t("Thư mà quy tắc cho bỏ qua Hộp thư đến thì không báo.")} value={want.people ? "people" : "all"} options={[["all", t("Mọi thư vào Hộp thư đến")], ["people", t("Chỉ nhóm Khách hàng")]]} onPick={(kind) => change({ ...want, people: kind === "people" })} />
					<div><button disabled={busy} onClick={() => run(async () => { await api.testPush({ title: CONFIG.app, body: t("Thông báo đang chạy tốt.") }); notify(t("Đã gửi thử. Không thấy thì kiểm tra cài đặt thông báo của máy.")); })}>{t("Gửi thử")}</button></div>
				</>
			)}
		</section>
	);
}

/** The pages of the settings, for an admin; everybody else has only the first. */
export function SettingsTabs({ page }: { page: string }) {
	const { me } = useShell();
	const tabs = [["settings", "/settings", t("Chung")], ["rules", rulesPath(), t("Quy tắc")], ["users", "/users", t("Người dùng")], ["domains", "/domains", t("Domain và gửi nhận")], ["keys", "/keys", "API"]] as const;
	if (me.role !== "admin" || !tabs.some(([id]) => id === page)) return null;
	return <nav className="tabs" aria-label={t("Cài đặt")}>{tabs.map(([id, path, name]) => <button key={id} ref={(tab) => { if (page === id) tab?.scrollIntoView({ block: "nearest", inline: "nearest" }); }} aria-current={page === id ? "page" : undefined} onClick={() => go(path)}>{name}</button>)}</nav>;
}

export function Settings({ onMe }: { onMe: (me: Me) => void }) {
	const [, changed] = useState(0);
	const looks = (key: Look, title: string, options: [string, string][]) => (
		<Pick name={key} title={title} value={look(key)} options={options} onPick={(value) => { setLook(key, value); changed((n) => n + 1); }} />
	);
	return (
		<main className="page">
			<div className="head"><h1>{t("Cài đặt")}</h1></div>
			<Account onMe={onMe} />
			<Notifications />
			<section className="settings">
				<h2>{t("Dịch thư")}</h2>
				{looks("translation", t("Dịch nội dung thư sang"), [["vi", "Tiếng Việt"], ["en", "English"]])}
			</section>
			<section className="settings">
				<h2>{t("Giao diện")}</h2>
				<p className="soft">{t("Thông báo, ngôn ngữ, dịch thư và giao diện lưu trên trình duyệt này. Máy khác, người khác chỉnh riêng.")}</p>
				{looks("size", t("Cỡ chữ"), [["small", t("Nhỏ")], ["normal", t("Vừa")], ["large", t("Lớn")]])}
				{looks("density", t("Khoảng cách danh sách"), [["roomy", t("Thoáng")], ["compact", t("Gọn, thấy nhiều thư hơn")]])}
			</section>
			<p className="soft version"><a href={`https://github.com/leeminkhoi/MailHive/releases/tag/v${CONFIG.version}`} target="_blank" rel="noreferrer">MailHive {CONFIG.version}</a></p>
		</main>
	);
}
