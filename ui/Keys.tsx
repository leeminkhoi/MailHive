import { useEffect, useState } from "react";
import { Ai } from "./Ai";
import { api } from "./api";
import { t } from "./i18n";
import { longTime, useShell } from "./shell";
import type { KeyRow } from "./types";

export function Keys() {
	const { ask, notify } = useShell();
	const [keys, setKeys] = useState<KeyRow[] | null>(null);
	const [made, setMade] = useState<{ name: string; key: string } | null>(null);
	const [error, setError] = useState("");
	const load = () => api.keys().then(setKeys, () => setError(t("Không tải được danh sách. Tải lại trang để thử lại.")));
	useEffect(() => void load(), []);

	async function add() {
		const name = await ask({ title: t("Tạo khoá API"), text: t("Đặt tên theo máy hoặc tool sẽ dùng, ví dụ máy nhà."), action: t("Tạo khoá"), input: "" });
		if (!name) return;
		api.addKey(name).then(({ key }) => { setMade({ name, key }); load(); }, () => notify(t("Chưa tạo được khoá. Thử lại.")));
	}
	async function remove({ id, name }: KeyRow) {
		if ((await ask({ title: t("Thu hồi khoá “{0}”?", name), text: t("Tool đang dùng khoá này không báo được cho {app} nữa, có hiệu lực ngay. Không lấy lại được, chỉ tạo khoá mới."), action: t("Thu hồi khoá"), danger: true })) === null) return;
		api.deleteKey(id).then(load, () => notify(t("Chưa thu hồi được khoá. Thử lại.")));
	}

	return (
		<main className="page">
			<div className="head">
				<h1>{t("Khoá API")}</h1>
				<button className="primary" onClick={add}>{t("Tạo khoá")}</button>
			</div>
			<p className="soft">{t("Cho tool khác báo domain vừa cài mail trên Cloudflare, để gửi được ngay. Khoá không đọc hay gửi được thư.")}</p>
			{error && <p className="note bad" role="alert">{error}</p>}
			{made && (
				<div className="handover key" role="status">
					<p>{t("Khoá")} <b>{made.name}</b>{t(". Chỉ hiện một lần. Chép vào tool sẽ dùng nó.")}</p>
					<output>{made.key}</output>
					<button onClick={() => navigator.clipboard.writeText(made.key).then(() => notify(t("Đã chép khoá.")), () => notify(t("Trình duyệt không cho chép. Bôi đen rồi chép tay.")))}>{t("Chép khoá")}</button>
					<button onClick={() => setMade(null)}>{t("Đóng")}</button>
				</div>
			)}
			{keys?.length === 0 && <p>{t("Chưa có khoá nào.")}</p>}
			<ul className="people">
				{keys?.map((key) => (
					<li key={key.id}>
						<div><b>{key.name}</b><span>{t("Tạo {0}", longTime(key.created_at))}</span></div>
						<div className="reads">{key.last_used_at ? t("Dùng gần nhất {0}", longTime(key.last_used_at)) : t("Chưa dùng lần nào")}</div>
						<button onClick={() => remove(key)}>{t("Thu hồi")}</button>
					</li>
				))}
			</ul>
			<Ai />
		</main>
	);
}
