import "@fontsource/be-vietnam-pro/400.css";
import "@fontsource/be-vietnam-pro/500.css";
import "@fontsource/be-vietnam-pro/600.css";
import "./style.css";
import { CONFIG } from "./config";
import { Keys } from "./Keys";
import { setLanguage } from "./look";
import "./phone";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { XIcon } from "@phosphor-icons/react";
import { api, readyStart } from "./api";
import { Domains } from "./Domains";
import { t } from "./i18n";
import { ChangePassword, Login } from "./Login";
import { Mail } from "./Mail";
import { disablePush, keepPush, toldPage } from "./push";
import { renewed } from "./phone";
import { go, readRoute, useRoute } from "./router";
import { type Question, type Shell, ShellContext, useShortcuts } from "./shell";
import { Rules } from "./Rules";
import { Settings, SettingsTabs } from "./Settings";
import { Sections, Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import { ApiError, type Draft, type DomainCount, type Folders, type Kind, type Me } from "./types";
import { Users } from "./Users";

const Composer = lazy(() => import("./Composer"));
const POLL_MS = 60_000;
/** The categories every mailbox starts with (src/classify.ts): shown in the language chosen until someone renames them. */
const KINDS = { person: "Khách hàng", order: "Đơn hàng", finance: "Thanh toán", notice: "Thông báo", promo: "Quảng cáo" } as const;
const named = (kind: Kind): Kind => { const name = KINDS[kind.key as keyof typeof KINDS]; return name === kind.name ? { ...kind, name: t(name) } : kind; };

function App() {
	const [me, setMe] = useState<Me | null>(null);
	const [state, setState] = useState<"loading" | "login" | "offline" | "ready">("loading");
	const start = (user: Me) => {
		setMe(user);
		setState("ready");
	};
	useEffect(() => {
		api.me().then(start, (e) => setState(e instanceof ApiError && e.status === 401 ? "login" : "offline"));
		// Any later answer "login needed" (session ended, user locked) brings the login back.
		const ended = () => setState("login");
		addEventListener("session-ended", ended);
		return () => removeEventListener("session-ended", ended);
	}, []);

	if (state === "loading") return null;
	if (state === "offline") {
		return (
			<main className="blocked">
				<h1>{t("Không tải được hộp thư")}</h1>
				<p>{t("Kiểm tra kết nối mạng rồi tải lại trang.")}</p>
				<button className="primary" onClick={() => location.reload()}>{t("Tải lại trang")}</button>
			</main>
		);
	}
	if (state === "login" || !me) return <Login onDone={start} />;
	if (me.mustChange) return <ChangePassword first onDone={() => start({ ...me, mustChange: false })} />;
	return <Main me={me} onMe={setMe} onLogout={() => disablePush().catch(() => {}).then(api.logout).then(() => setState("login"), () => setState("offline"))} />;
}

function Main({ me, onMe, onLogout }: { me: Me; onMe: (me: Me) => void; onLogout: () => void }) {
	const route = useRoute();
	const [version, setVersion] = useState(0);
	const [allDomains, setDomains] = useState<DomainCount[]>([]);
	const [counts, setCounts] = useState<Folders>({ labels: [], kinds: [], unread: {}, categories: {}, drafts: 0 });
	const domains = useMemo(() => allDomains.filter((d) => !!d.dash === route.dash), [allDomains, route.dash]);
	const [menu, setMenu] = useState(false);
	const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
	const [question, setQuestion] = useState<(Question & { answer: (value: string | null) => void }) | null>(null);
	const [draft, setDraft] = useState<{ draft: Draft; fresh: boolean } | null>(null);
	const closeDraft = useRef<() => Promise<unknown>>(async () => {});
	const toastTimer = useRef(0);

	const refresh = useCallback(() => setVersion((n) => n + 1), []);
	useEffect(() => {
		const timer = setInterval(() => document.visibilityState === "visible" && refresh(), POLL_MS);
		return () => clearInterval(timer);
	}, []);
	useEffect(() => {
		keepPush().catch(() => {});
		// From ui/public/sw.js: new mail, or a click on a notification; the click also when its message did not arrive.
		const open = () => void toldPage().then((url) => { if (url) { go(url); refresh(); } }, () => {});
		const told = ({ data }: MessageEvent<{ refresh?: boolean; open?: string }>) => { if (data.open) { go(data.open); open(); } refresh(); };
		const seen = () => { if (document.visibilityState === "visible") open(); };
		open();
		navigator.serviceWorker?.addEventListener("message", told);
		document.addEventListener("visibilitychange", seen);
		addEventListener("focus", seen);
		return () => {
			navigator.serviceWorker?.removeEventListener("message", told);
			document.removeEventListener("visibilitychange", seen);
			removeEventListener("focus", seen);
		};
	}, []);
	// The app on a home screen is never loaded again by itself: when it comes back to the front with nothing begun, take the new version.
	const idle = useRef(false);
	idle.current = route.page === "mail" && !draft && !question;
	useEffect(() => {
		const back = () => { if (document.visibilityState === "visible" && idle.current) renewed().then((is) => is && idle.current && location.reload()); };
		document.addEventListener("visibilitychange", back);
		return () => document.removeEventListener("visibilitychange", back);
	}, []);
	useEffect(() => void api.domains().then(setDomains, () => {}), [version]);
	useEffect(() => void api.folders(route.dash, route.domain).then((fresh) => setCounts({ ...fresh, kinds: fresh.kinds.map(named) }), () => {}), [version, route.dash, route.domain]);
	const unread = allDomains.reduce((sum, d) => sum + d.unread, 0);
	useEffect(() => void (document.title = unread ? `(${unread}) ${CONFIG.app}` : CONFIG.app), [unread]);
	useEffect(() => setMenu(false), [route.page, route.dash, route.folder, route.domain, route.category]);

	const notify = useCallback((text: string, undo?: () => void) => {
		clearTimeout(toastTimer.current);
		setToast({ text, undo });
		toastTimer.current = window.setTimeout(() => setToast(null), undo ? 8000 : 5000);
	}, []);
	const shell: Shell = useMemo(
		() => ({
			me,
			domains,
			labels: counts.labels,
			kinds: counts.kinds,
			version,
			refresh,
			notify,
			ask: (q) => new Promise((answer) => setQuestion({ ...q, answer })),
			compose: async (input) => {
				try {
					await closeDraft.current(); // one at a time: the open one is saved first
					setDraft("draft" in input ? { draft: await api.draft(input.draft), fresh: false } : { draft: await api.newDraft(input), fresh: true });
				} catch {
					notify(t("Không mở được khung soạn thư. Thử lại."));
				}
			},
		}),
		[me, domains, counts, version],
	);
	useShortcuts({ c: () => me.canSend && shell.compose({ mode: "new", domain: route.domain }) });

	return (
		<ShellContext value={shell}>
			<Topbar route={route} onMenu={() => setMenu(true)} onLanguage={(to) => closeDraft.current().then(() => setLanguage(to), () => notify(t("Chưa lưu được. Thử lại sau ít phút.")))} onLogout={onLogout} />
			<div className={`shell ${menu ? "menu-open" : ""}`}>
				<Sidebar route={route} domains={domains} allDomains={allDomains} counts={counts} onChosen={() => setMenu(false)} />
				<button className="scrim" aria-label={t("Đóng menu")} onClick={() => setMenu(false)} />
				<div className="content">
					{route.page === "mail" ? (
						<Mail route={route} />
					) : (
						<>
							<SettingsTabs page={route.page} />
							{route.page === "rules" && me.role === "admin" && <div className="rules-section"><Sections route={route} domains={allDomains} /></div>}
							{route.page === "users" && me.role === "admin" ? <Users me={me.email} /> : route.page === "domains" && me.role === "admin" ? <Domains /> : route.page === "keys" && me.role === "admin" ? <Keys /> : route.page === "rules" && me.role === "admin" ? <Rules key={location.search} /> : route.page === "settings" ? <Settings onMe={onMe} /> : <ChangePassword first={false} onDone={() => { notify(t("Đã đổi mật khẩu.")); go("/"); }} onCancel={() => go("/")} />}
						</>
					)}
				</div>
			</div>
			{draft && (
				<Suspense>
					<Composer key={draft.draft.id} {...draft} closeRef={closeDraft} onClose={() => { closeDraft.current = async () => {}; setDraft(null); refresh(); }} />
				</Suspense>
			)}
			{question && <Ask key={question.title} question={question} onDone={(value) => { question.answer(value); setQuestion(null); }} />}
			<div className="toasts" role="status">
				{toast && (
					<div className="toast">
						<span>{toast.text}</span>
						{toast.undo && <button onClick={() => { toast.undo!(); setToast(null); }}>{t("Hoàn tác")}</button>}
						<button className="icon" aria-label={t("Đóng thông báo")} onClick={() => setToast(null)}><XIcon size={16} /></button>
					</div>
				)}
			</div>
		</ShellContext>
	);
}

function Ask({ question, onDone }: { question: Question; onDone: (value: string | null) => void }) {
	const [value, setValue] = useState(question.input ?? "");
	const dialog = useRef<HTMLDialogElement>(null);
	useEffect(() => dialog.current?.showModal(), []);
	return (
		<dialog ref={dialog} className="ask" aria-labelledby="ask-title" onCancel={(e) => { e.preventDefault(); onDone(null); }}>
			<form onSubmit={(e) => { e.preventDefault(); onDone(value.trim()); }}>
				<h2 id="ask-title">{question.title}</h2>
				{question.text && <p>{question.text}</p>}
				{question.input !== undefined && <input aria-labelledby="ask-title" autoFocus required maxLength={question.maxLength ?? 60} value={value} onChange={(e) => setValue(e.target.value)} />}
				<div className="actions">
					<button type="button" onClick={() => onDone(null)}>{t("Huỷ")}</button>
					<button className={question.danger ? "primary destroy" : "primary"}>{question.action}</button>
				</div>
			</form>
		</dialog>
	);
}

readyStart(readRoute());
createRoot(document.getElementById("root")!).render(<App />);
