import { useEffect, useRef, useState } from "react";
import { ImageIcon } from "@phosphor-icons/react";
import { api } from "./api";
import { fit, page } from "./frame";
import { t } from "./i18n";
import type { Email } from "./types";

/** The text of a mail from a stranger, shown without letting it run anything or load anything by itself. */
export function MailBody({ email }: { email: Email }) {
	const [images, setImages] = useState(false);
	const [inside, setInside] = useState<(readonly [cid: string, url: string])[]>([]);
	const html = inside.reduce((all, [cid, url]) => all?.replaceAll(`cid:${cid}`, url) ?? null, email.html_body);
	const frame = useRef<HTMLIFrameElement>(null);

	// Pictures that came inside the mail (cid:) are put in as data, the frame itself may not fetch.
	useEffect(() => {
		const inline = email.attachments.flatMap((file, index) => {
			const cid = file.contentId?.replace(/^<|>$/g, "");
			return cid && /^image\//.test(file.type) && email.html_body?.includes(`cid:${cid}`) ? [{ cid, type: file.type, index }] : [];
		});
		if (inline.length === 0) return;
		let gone = false;
		Promise.all(inline.map(async ({ cid, type, index }) => [cid, await dataUrl(api.attachmentUrl(email.id, index), type)] as const)).then((found) => {
			if (!gone) setInside(found);
		}, () => {});
		return () => void (gone = true);
	}, [email.id]);

	// No loop: only on load, on a new picture, on a new width.
	const measure = () => { if (frame.current) fit(frame.current); };
	useEffect(() => {
		if (!frame.current) return;
		let width = frame.current.clientWidth;
		const observer = new ResizeObserver(([entry]) => {
			if (Math.abs(entry!.contentRect.width - width) < 1) return;
			width = entry!.contentRect.width;
			measure();
		});
		observer.observe(frame.current);
		return () => observer.disconnect();
	}, []);

	if (!html) return <div className="text">{email.text_body || t("Thư không có nội dung.")}</div>;
	const remote = /(?:src|background)\s*=\s*["']?\s*https?:|url\(\s*["']?https?:/i.test(html);
	return (
		<>
			{remote && !images && (
				<p className="images"><ImageIcon size={18} /><span className="not-small">{t("Ảnh từ bên ngoài đang bị chặn để người gửi không biết bạn đã mở thư.")}</span><span className="just-small">{t("Ảnh từ bên ngoài đang bị chặn")}</span><button onClick={() => setImages(true)}>{t("Hiện ảnh")}</button></p>
			)}
			{/* allow-same-origin only lets this page measure the frame. Never add allow-scripts next to it. */}
			<iframe
				ref={frame}
				title={t("Nội dung thư")}
				sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
				srcDoc={page(html, images)}
				onLoad={() => {
					measure();
					frame.current?.contentDocument?.addEventListener("load", measure, true);
				}}
			/>
		</>
	);
}

async function dataUrl(url: string, type: string): Promise<string> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	const blob = new Blob([await response.arrayBuffer()], { type });
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result as string);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}
