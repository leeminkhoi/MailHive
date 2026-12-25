import { type FormEvent, type ReactNode, useState } from "react";
import { api } from "./api";
import { language, t } from "./i18n";
import { setLanguage } from "./look";
import { ApiError, type Me } from "./types";

export function Login({ onDone }: { onDone: (me: Me) => void }) {
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	return (
		<Card title={t("Đăng nhập {app}")} action={t("Đăng nhập")} run={async () => onDone(await api.login(email, password))} errors={{ 401: t("Sai email hoặc mật khẩu."), 429: t("Thử quá nhiều lần. Đợi 1 phút rồi thử lại.") }}>
			<label>Email<input type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
			<label>{t("Mật khẩu")}<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
			<p className="hint">{t("Quên mật khẩu? Nhờ quản trị viên cấp mật khẩu mới.")}</p>
			<button type="button" className="text" onClick={() => setLanguage(language === "en" ? "vi" : "en")}>{language === "en" ? "Tiếng Việt" : "English"}</button>
		</Card>
	);
}

export function ChangePassword({ first, onDone, onCancel }: { first: boolean; onDone: () => void; onCancel?: () => void }) {
	const [current, setCurrent] = useState("");
	const [password, setPassword] = useState("");
	return (
		<Card title={first ? t("Đặt mật khẩu của bạn") : t("Đổi mật khẩu")} action={t("Lưu mật khẩu")} onCancel={onCancel} run={async () => { await api.changePassword(current, password); onDone(); }}
			errors={{ 400: t("Mật khẩu mới cần 10 ký tự trở lên và khác mật khẩu hiện tại."), 403: t("Mật khẩu hiện tại không đúng."), 429: t("Thử quá nhiều lần. Đợi 1 phút rồi thử lại.") }}>
			<p className="hint">{first ? t("Mật khẩu tạm chỉ dùng một lần. Đặt mật khẩu riêng để mở hộp thư.") : t("Các thiết bị khác sẽ phải đăng nhập lại.")}</p>
			<label>{first ? t("Mật khẩu tạm") : t("Mật khẩu hiện tại")}<input type="password" autoComplete="current-password" required autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
			<label>{t("Mật khẩu mới, từ 10 ký tự")}<input type="password" autoComplete="new-password" required minLength={10} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
		</Card>
	);
}

function Card({ title, action, run, errors, onCancel, children }: { title: string; action: string; run: () => Promise<void>; errors: Record<number, string>; onCancel?: () => void; children: ReactNode }) {
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	async function submit(event: FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			await run();
		} catch (e) {
			setError((e instanceof ApiError && errors[e.status]) || t("Không kết nối được. Kiểm tra mạng rồi thử lại."));
			setBusy(false);
		}
	}
	return (
		<main className="card">
			<form className="form" onSubmit={submit}>
				<h1>{title}</h1>
				{children}
				{error && <p className="note bad" role="alert">{error}</p>}
				<div className="actions">
					<button className="primary" disabled={busy}>{action}</button>
					{onCancel && <button type="button" onClick={onCancel}>{t("Huỷ")}</button>}
				</div>
			</form>
		</main>
	);
}
