import { type FormEvent, useEffect, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
import { useShell } from "./shell";
import { type AiRow, ApiError } from "./types";

/** Known addresses, each with a cheap, fast model to begin with. */
const PROVIDERS = [
	["OpenAI", "https://api.openai.com/v1", "gpt-6-luna"],
	["Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-3.1-flash-lite"],
	["Claude", "https://api.anthropic.com/v1", "claude-haiku-5-5"],
	["DeepSeek", "https://api.deepseek.com", "deepseek-flash"],
	["OpenRouter", "https://openrouter.ai/api/v1", ""],
] as const;

/** Which AI translates mails: Workers AI, or another one with a key of its own. */
export function Ai() {
	const { ask, notify } = useShell();
	const [saved, setSaved] = useState<AiRow | null>(null);
	const [picked, setPicked] = useState<string | null>(null); // null = not loaded, "" = Workers AI, "other" = any address
	const [url, setUrl] = useState("");
	const [model, setModel] = useState("");
	const [key, setKey] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	function show(row: AiRow | null) {
		setSaved(row);
		setPicked(row ? (PROVIDERS.find(([, address]) => address === row.url)?.[0] ?? "other") : "");
		setUrl(row?.url ?? "");
		setModel(row?.model ?? "");
		setKey("");
	}
	useEffect(() => void api.ai().then(show, () => setError(t("Không tải được danh sách. Tải lại trang để thử lại."))), []);

	function pick(name: string) {
		const provider = PROVIDERS.find(([id]) => id === name);
		const address = provider?.[1] ?? "";
		setPicked(name);
		setUrl(address);
		setModel(saved && saved.url === address ? saved.model : (provider?.[2] ?? ""));
		setKey("");
		setError("");
	}
	async function submit(event: FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			const { said, ...row } = await api.saveAi({ url, model, key });
			show(row);
			notify(t("Đã lưu. Dịch thử: {0}", said));
		} catch (e) {
			setError(e instanceof ApiError && e.status === 400 ? t("Kiểm tra lại địa chỉ (https), model và khoá.") : e instanceof ApiError && e.status === 502 ? t("AI này chưa dịch được nên chưa lưu. {0}", e.detail) : t("Chưa lưu được. Thử lại sau ít phút."));
		}
		setBusy(false);
	}
	async function remove() {
		if ((await ask({ title: t("Quay lại Workers AI?"), text: t("Khoá đang lưu bị xoá. Muốn dùng lại phải nhập lại."), action: t("Dùng Workers AI"), danger: true })) === null) return;
		api.deleteAi().then(() => show(null), () => notify(t("Chưa lưu được. Thử lại sau ít phút.")));
	}

	const kept = !!saved && saved.url === url;
	return (
		<section className="settings">
			<h2>{t("AI dịch thư")}</h2>
			<p className="soft">{saved ? t("Đang dùng {0}, khoá …{1}.", saved.model, saved.key_end) : t("Đang dùng Workers AI của Cloudflare, không cần khoá.")}</p>
			{picked !== null && (
				<form onSubmit={submit}>
					<label>{t("Dịch bằng")}
						<select value={picked} onChange={(e) => pick(e.target.value)}>
							<option value="">Workers AI</option>
							{PROVIDERS.map(([name]) => <option key={name}>{name}</option>)}
							<option value="other">{t("Nơi khác (chuẩn OpenAI)")}</option>
						</select>
					</label>
					{picked && (
						<>
							{picked === "other" && <label>{t("Địa chỉ API")}<input type="url" required maxLength={300} placeholder="https://…/v1" value={url} onChange={(e) => setUrl(e.target.value)} /></label>}
							<label>Model<input required maxLength={200} autoCapitalize="off" autoCorrect="off" spellCheck={false} value={model} onChange={(e) => setModel(e.target.value)} /></label>
							<label>{t("Khoá API")}<input type="password" autoComplete="new-password" required={!kept} maxLength={500} placeholder={kept ? t("Để trống: giữ khoá …{0}", saved.key_end) : ""} value={key} onChange={(e) => setKey(e.target.value)} /></label>
							<p className="soft">{t("Khi ai đó bấm dịch, nội dung thư được gửi tới nơi này và tính tiền vào khoá của bạn. Có nơi dùng nội dung gửi bằng khoá miễn phí để cải thiện sản phẩm, như Gemini.")}</p>
						</>
					)}
					{error && <p className="bad" role="alert">{error}</p>}
					{picked ? <button className="primary" disabled={busy}>{busy ? t("Đang thử") : t("Thử và lưu")}</button> : saved && <button type="button" onClick={remove}>{t("Dùng Workers AI")}</button>}
				</form>
			)}
			{picked === null && error && <p className="bad" role="alert">{error}</p>}
		</section>
	);
}
