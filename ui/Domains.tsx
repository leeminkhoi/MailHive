import { type FormEvent, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { CONFIG } from "./config";
import { t } from "./i18n";
import { useShell } from "./shell";
import { ApiError, type DomainRow, type Receives } from "./types";

const PAGE = 25;
const STALE_MS = 24 * 3_600_000;
// Cloudflare takes 1,200 calls in 5 minutes from everything that uses the token: reading 25 domains is 75, turning sending on up to 20.
const READ_MS = 22_000;
const CHANGE_MS = 5_000;
const wait = (ms: number) => new Promise((done) => setTimeout(done, Math.max(0, ms)));
const PLACES: Record<Receives, string> = { mailhive: CONFIG.app, dash: CONFIG.section, worker: t("Worker khác"), forward: t("Chuyển tiếp thẳng"), drop: t("Bỏ thư"), off: t("Không nhận") };
type Filter = "all" | "mailhive" | "dash" | "other" | "sending" | "mute";
const movable = (d: DomainRow) => d.receives === "forward" && !!d.routing; // the Dash's are moved one by one, with its warning
const mute = (d: DomainRow) => d.sending === "off" || d.sending === "none";
const FILTERS: [Filter, string, (d: DomainRow) => boolean][] = [
	["all", t("Tất cả"), () => true],
	["mailhive", t("Ở {app}"), (d) => d.receives === "mailhive"],
	...(CONFIG.section ? [["dash", t("Ở {section}"), (d) => d.receives === "dash"] as [Filter, string, (d: DomainRow) => boolean]] : []),
	["other", t("Nơi khác"), (d) => d.receives !== null && d.receives !== "mailhive" && d.receives !== "dash"],
	["sending", t("Gửi được"), (d) => d.sending === "on"],
	["mute", t("Chưa bật gửi"), mute],
];

const message = (e: unknown) => (e instanceof ApiError ? (e.message === "Email Routing is off" ? t("Email Routing của domain này đang tắt. Bật trong Cloudflare trước, việc đó đổi bản ghi MX.") : e.message) : t("Không kết nối được. Thử lại."));

export function Domains() {
	const { ask } = useShell();
	const [rows, setRows] = useState<DomainRow[] | null>(null);
	const [q, setQ] = useState("");
	const [filter, setFilter] = useState<Filter>("all");
	const [shown, setShown] = useState(PAGE);
	const [open, setOpen] = useState<string | null>(null);
	const [error, setError] = useState("");
	const [syncing, setSyncing] = useState(false);
	const [importing, setImporting] = useState(false);
	const [imported, setImported] = useState<string | null>(null);
	const asked = useRef(new Set<string>());
	const here = useRef(true);
	const [picked, setPicked] = useState<Set<string>>(new Set());
	const [work, setWork] = useState<{ name: string; done: number; total: number } | null>(null);
	const [report, setReport] = useState<string[]>([]);
	useEffect(() => { here.current = true; return () => void (here.current = false); }, []);

	const merge = (fresh: DomainRow[]) => setRows((before) => before?.map((row) => fresh.find((f) => f.domain === row.domain) ?? row) ?? null);

	async function sync() {
		setSyncing(true);
		setError("");
		try {
			await api.syncDomains();
			asked.current.clear();
			setRows((await api.allDomains()).map((row) => ({ ...row, checked_at: null })));
		} catch (e) {
			setError(message(e));
		}
		setSyncing(false);
	}
	async function importDash() {
		setImporting(true);
		setError("");
		try {
			let queued = 0;
			let cursor: string | null = null;
			do {
				const page = await api.importDash(cursor);
				queued += page.queued;
				cursor = page.cursor;
				setImported(t("Đang lấy {0} thư", queued));
			} while (cursor);
			setImported(queued ? t("Đang chuyển {0} thư cũ vào mục {section}, xong sau vài phút.", queued) : t("Mục {section} đã có đủ thư."));
		} catch (e) {
			setImported(null);
			setError(message(e));
		}
		setImporting(false);
	}
	useEffect(() => {
		api.allDomains().then((list) => (list.length ? setRows(list) : (setRows([]), sync())), (e) => setError(message(e)));
	}, []);

	const test = FILTERS.find(([key]) => key === filter)![2];
	const found = rows?.filter((row) => row.domain.includes(q.trim().toLowerCase()) && test(row)) ?? [];
	const visible = found.slice(0, shown);

	// Everything older than a day is read again, 25 at a time, what is on screen first. Stops when the page is left.
	const stale = (row: DomainRow) => !asked.current.has(row.domain) && (!row.checked_at || Date.now() - Date.parse(row.checked_at) > STALE_MS);
	const batch = !work && !syncing ? [...visible, ...(rows ?? [])].filter(stale).map((row) => row.domain).filter((domain, i, all) => all.indexOf(domain) === i).slice(0, PAGE) : [];
	const key = batch.join();
	const nextRead = useRef(0);
	useEffect(() => {
		if (!key) return;
		const timer = setTimeout(() => {
			nextRead.current = Date.now() + READ_MS;
			for (const domain of batch) asked.current.add(domain);
			api.checkDomains(batch).then(merge, (e) => setError(message(e)));
		}, Math.max(400, nextRead.current - Date.now()));
		return () => clearTimeout(timer);
	}, [key]);

	/** The same step for many domains, one after the other; what fails is listed and the rest goes on. */
	async function each(name: string, list: DomainRow[], step: (row: DomainRow) => Promise<{ row: DomainRow; note?: string }>) {
		setError("");
		const notes: string[] = [];
		for (const [i, row] of list.entries()) {
			if (!here.current) return;
			setWork({ name, done: i, total: list.length });
			const started = Date.now();
			try {
				const result = await step(row);
				merge([result.row]);
				if (result.note) notes.push(`${row.domain}: ${result.note}`);
			} catch (e) {
				notes.push(`${row.domain}: ${message(e)}`);
			}
			if (i < list.length - 1) await wait(CHANGE_MS - (Date.now() - started));
		}
		setWork(null);
		setPicked(new Set());
		setReport([t("{0}: xong {1} domain{2}.", name, list.length, notes.length ? t(", {0} cần xem lại", notes.length) : ""), ...notes]);
	}
	const chosen = rows?.filter((row) => picked.has(row.domain)) ?? [];
	const [toMove, toSend] = [chosen.filter(movable), chosen.filter(mute)];
	async function moveAll() {
		if ((await ask({ title: t("Chuyển {0} domain sang {app}?", toMove.length), text: t("Thư mới vào {app} và vẫn được chuyển tiếp tới địa chỉ đang nhận. Trả về như cũ được trong Thiết lập của từng domain."), action: t("Chuyển {0} domain", toMove.length) })) === null) return;
		each(t("Chuyển sang {app}"), toMove, async (row) => ({ row: await api.route(row.domain, "mailhive", row.target ?? row.default_forward) }));
	}
	async function sendAll() {
		if ((await ask({ title: t("Bật gửi cho {0} domain?", toSend.length), text: t("Bật Email Sending và thêm bản ghi DNS còn thiếu. Bản ghi đang có không bị sửa."), action: t("Bật gửi {0} domain", toSend.length) })) === null) return;
		each(t("Bật gửi"), toSend, async (row) => {
			const { domain, conflicts } = await api.enableSending(row.domain);
			return { row: domain, note: conflicts.length ? t("DNS cần xem bằng tay: {0}", conflicts.join(", ")) : undefined };
		});
	}
	const allPicked = found.length > 0 && found.every((row) => picked.has(row.domain));
	const unread = rows?.filter((row) => !row.checked_at).length ?? 0;
	return (
		<main className="page">
			<div className="head">
				<h1>Domain</h1>
				{CONFIG.section && <button disabled={importing} title={t("Chép thư {days} ngày qua của {section} vào mục {section} ở đây, tính là đã đọc. Thư trên {section} giữ nguyên.")} onClick={importDash}>{t("Lấy thư cũ từ {section}")}</button>}
				<button disabled={syncing} onClick={sync}>{syncing ? t("Đang đọc Cloudflare") : t("Đọc lại từ Cloudflare")}</button>
			</div>
			<div className="filters">
				<input type="search" aria-label={t("Tìm domain")} placeholder={t("Tìm domain")} value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} />
				{FILTERS.map(([value, label, matches]) => (
					<button key={value} aria-pressed={filter === value} onClick={() => { setFilter(value); setShown(PAGE); }}>{label} <span>{rows?.filter(matches).length ?? 0}</span></button>
				))}
			</div>
			{unread > 0 && <p className="hint" role="status">{t("Đang đọc trạng thái từ Cloudflare:")} {rows!.length - unread}{t("/{0} domain. Số ở các nhóm sẽ tăng dần, để trang này mở.", rows!.length)}</p>}
			{rows && found.length > 0 && (
				<div className="bulk">
					<label className="choice"><input type="checkbox" checked={allPicked} disabled={!!work} onChange={() => setPicked(allPicked ? new Set() : new Set(found.map((row) => row.domain)))} />{picked.size ? t("Đã chọn {0}", picked.size) : t("Chọn cả {0} domain", found.length)}</label>
					{work ? <span className="grow" role="status">{t("{0}: {1}/{2}, để trang này mở", work.name, work.done, work.total)}</span> : picked.size > 0 && (
						<>
							<button disabled={!toMove.length} title={t("Domain đang chuyển tiếp thẳng")} onClick={moveAll}>{t("Chuyển sang {app} ({0})", toMove.length)}</button>
							<button disabled={!toSend.length} title={t("Domain chưa bật gửi")} onClick={sendAll}>{t("Bật gửi ({0})", toSend.length)}</button>
						</>
					)}
				</div>
			)}
			{report.length > 0 && <div className="note" role="status">{report.map((line) => <p key={line}>{line}</p>)}</div>}
			{error && <p className="note bad" role="alert">{error}</p>}
			{imported && <p className="note" role="status">{imported}</p>}
			{rows && found.length === 0 && !syncing && !error && <p className="note">{t("Không có domain nào khớp.")}</p>}
			<ul className="zones">
				{visible.map((row) => (
					<li key={row.domain}>
						<div className="zone">
							<input type="checkbox" aria-label={t("Chọn {0}", row.domain)} checked={picked.has(row.domain)} disabled={!!work} onChange={(e) => setPicked((before) => { const next = new Set(before); e.target.checked ? next.add(row.domain) : next.delete(row.domain); return next; })} />
							<b>{row.domain}</b>
							<span className={`place ${row.receives ?? ""}`}>{row.error ? t("Không đọc được") : row.receives ? (row.routing ? PLACES[row.receives] : t("Email Routing tắt")) : t("Đang đọc")}{row.receives === "mailhive" ? row.forward_to && <small>{t("và chuyển tiếp tới {0}", row.forward_to)}</small> : row.receives && row.target && <small>{row.target}</small>}</span>
							<span className={row.sending === "on" ? "sends" : "soft"}>{row.sending === "on" ? t("Gửi được") : row.sending ? t("Chưa bật gửi") : row.sending_error ? t("Chưa đọc được gửi") : ""}</span>
							<button aria-expanded={open === row.domain} onClick={() => setOpen(open === row.domain ? null : row.domain)}>{open === row.domain ? t("Đóng") : t("Thiết lập")}</button>
						</div>
						{open === row.domain && <Panel row={row} onChange={(fresh) => merge([fresh])} />}
					</li>
				))}
			</ul>
			{found.length > shown && <button className="more" onClick={() => setShown(shown + PAGE)}>{t("Xem thêm {0} trong", Math.min(PAGE, found.length - shown))} {found.length - shown} {t("domain còn lại")}</button>}
		</main>
	);
}

function Panel({ row, onChange }: { row: DomainRow; onChange: (row: DomainRow) => void }) {
	const here = row.receives === "mailhive";
	const [forward, setForward] = useState(row.forward_to ?? (row.receives === "forward" ? (row.target ?? "") : here ? "" : row.default_forward));
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [done, setDone] = useState("");

	async function run(action: () => Promise<DomainRow>, text: string) {
		setBusy(true);
		setError("");
		setDone("");
		try {
			onChange(await action());
			setDone(text);
			setConfirming(false);
		} catch (e) {
			setError(message(e));
		}
		setBusy(false);
	}
	async function sending() {
		let text = "";
		await run(async () => {
			const answer = await api.enableSending(row.domain);
			text = t("Đã bật gửi. Thêm {0} bản ghi DNS.{1}", answer.added.length, answer.conflicts.length ? t(" Cần xem lại bằng tay: {0}.", answer.conflicts.join(", ")) : "");
			return answer.domain;
		}, "");
		if (text) setDone(text);
	}
	const previous = row.previous && row.previous.receives !== "dash" ? row.previous : null;

	return (
		<div className="panel">
			<section>
				<h2>{t("Nhận thư")}</h2>
				{row.error ? <p className="bad">{row.error}</p> : !row.routing ? (
					<p>{t("Email Routing đang tắt. Bật trong Cloudflare trước, việc đó đổi bản ghi MX của domain.")}</p>
				) : here ? (
					<>
						<form onSubmit={(e: FormEvent) => { e.preventDefault(); run(() => api.setForward(row.domain, forward), t("Đã lưu địa chỉ chuyển tiếp.")); }}>
							<Forward value={forward} onChange={setForward} />
							<button disabled={busy}>{t("Lưu chuyển tiếp")}</button>
						</form>
						<div className="actions">
							{CONFIG.section && <button disabled={busy} onClick={() => run(() => api.route(row.domain, "dash"), t("{section} nhận thư mới của domain này."))}>{t("Chuyển về {section}")}</button>}
							{previous && <button disabled={busy} onClick={() => run(() => api.route(row.domain, "previous"), t("Đã trả về như trước khi chuyển."))}>{t("Trả về như cũ: {0} {1}", PLACES[previous.receives].toLowerCase(), previous.target ?? "")}</button>}
						</div>
						<p className="hint">{t("Thư đã nhận vẫn ở lại {app}.")}</p>
					</>
				) : confirming ? (
					<form onSubmit={(e: FormEvent) => { e.preventDefault(); run(() => api.route(row.domain, "mailhive", forward), t("{app} nhận thư mới của domain này.")); }}>
						{row.receives === "dash" && <p className="warning">{t("{section} sẽ ngừng nhận thư mới của {0}, cả những việc nó tự làm với thư đó. Địa chỉ chuyển tiếp đặt ở {section} cũng ngừng chạy, cần nhập lại bên dưới.", row.domain)}</p>}
						{row.receives === "forward" && <p className="warning">{t("Thư đang chuyển thẳng tới {0}. Giữ địa chỉ này bên dưới để thư vẫn về đó.", row.target ?? "")}</p>}
						<Forward value={forward} onChange={setForward} />
						<div className="actions">
							<button className="primary" disabled={busy}>{t("Chuyển {0} sang {app}", row.domain)}</button>
							<button type="button" onClick={() => setConfirming(false)}>{t("Huỷ")}</button>
						</div>
					</form>
				) : (
					<button className="primary" onClick={() => setConfirming(true)}>{t("Chuyển sang {app}")}</button>
				)}
			</section>
			<section>
				<h2>{t("Gửi thư")}</h2>
				{row.sending === "on" ? <SenderForm row={row} busy={busy} save={(sender) => run(() => api.setSender(row.domain, sender), t("Đã lưu cách ký tên."))} /> : row.sending_error ? (
					<p className="bad">{t("Không đọc được: {0}. Token cần quyền Email Sending: Edit và DNS: Edit.", row.sending_error)}</p>
				) : (
					<>
						<p>{t("Bật Email Sending và thêm bản ghi DNS còn thiếu. Bản ghi đang có không bị sửa.")}</p>
						<button disabled={busy} onClick={sending}>{t("Bật gửi thư")}</button>
					</>
				)}
			</section>
			{busy && <p className="hint" role="status">{t("Đang làm việc với Cloudflare")}</p>}
			{error && <p className="bad" role="alert">{error}</p>}
			{done && <p className="done" role="status">{done}</p>}
		</div>
	);
}

function SenderForm({ row, busy, save }: { row: DomainRow; busy: boolean; save: (sender: { name: string; local: string; signature: string }) => void }) {
	const [name, setName] = useState(row.sender_name ?? "");
	const [local, setLocal] = useState(row.sender_local ?? "");
	const [signature, setSignature] = useState(row.signature ?? "");
	return (
		<form onSubmit={(e: FormEvent) => { e.preventDefault(); save({ name, local, signature }); }}>
			<label>{t("Tên người gửi")}<input maxLength={100} placeholder={t("Tên shop khách nhìn thấy")} value={name} onChange={(e) => setName(e.target.value)} /></label>
			<label>{t("Địa chỉ gửi khi soạn thư mới")}<span className="address-input"><input placeholder="support" value={local} onChange={(e) => setLocal(e.target.value)} />@{row.domain}</span></label>
			<label>{t("Chữ ký")}<textarea rows={3} maxLength={2000} value={signature} onChange={(e) => setSignature(e.target.value)} /></label>
			<button disabled={busy}>{t("Lưu cách ký tên")}</button>
		</form>
	);
}

function Forward({ value, onChange }: { value: string; onChange: (value: string) => void }) {
	return (
		<label>
			{t("Đồng thời chuyển tiếp tới")}
			<input type="email" placeholder={t("Để trống nếu không cần")} value={value} onChange={(e) => onChange(e.target.value)} />
			<small>{t("Địa chỉ phải được xác minh trong Cloudflare, mục Destination addresses.")}</small>
		</label>
	);
}
