import { useEffect, useRef, useState } from "react";
import { DesktopIcon, GearSixIcon, KeyIcon, ListIcon, MagnifyingGlassIcon, MoonIcon, SignOutIcon, SlidersHorizontalIcon, SunIcon } from "@phosphor-icons/react";
import { CONFIG } from "./config";
import { language, t } from "./i18n";
import { look, setLook } from "./look";
import { initial } from "./Mail";
import { touch } from "./phone";
import { go, mailPath, type Route } from "./router";
import { useShell, useShortcuts } from "./shell";
import { Menu } from "./Sidebar";
import { FilterPanel } from "./Sort";

const THEMES = [["light", t("Sáng"), SunIcon], ["dark", t("Tối"), MoonIcon], ["system", t("Theo máy"), DesktopIcon]] as const;

export function Topbar({ route, onMenu, onLanguage, onLogout }: { route: Route; onMenu: () => void; onLanguage: (to: string) => void; onLogout: () => void }) {
	const { me } = useShell();
	const [theme, setTheme] = useState(() => look("theme"));
	return (
		<header className="topbar">
			<button className="icon only-small" aria-label={t("Mở menu")} onClick={onMenu}><ListIcon size={20} /></button>
			<button className="brand" title={t("Hộp thư đến")} onClick={() => go(mailPath({}))}><img src="/icon.svg" alt="" width="26" height="26" />{CONFIG.app}</button>
			<div className="grow">{route.page === "mail" && <Search route={route} />}</div>
			<Menu label={t("Tài khoản")} icon={<span className="avatar">{initial(me.name)}</span>}>
				<p className="me"><b>{me.name}</b><small>{me.email}</small></p>
				<button aria-current={["settings", "rules", "users", "domains", "keys"].includes(route.page) ? "page" : undefined} onClick={() => go("/settings")}><GearSixIcon size={16} />{t("Cài đặt")}</button>
				<div className="choose" role="group" aria-label={t("Ngôn ngữ")}><span>{t("Ngôn ngữ")}</span>
					{([["vi", "Tiếng Việt"], ["en", "English"]] as const).map(([id, name]) => <button key={id} aria-label={name} title={name} aria-pressed={language === id} onClick={() => language !== id && onLanguage(id)}>{id.toUpperCase()}</button>)}
				</div>
				<div className="choose" role="group" aria-label={t("Màu nền")}><span>{t("Màu nền")}</span>
					{THEMES.map(([id, name, Icon]) => <button key={id} aria-label={name} title={name} aria-pressed={theme === id} onClick={() => { setLook("theme", id); setTheme(id); }}><Icon size={18} /></button>)}
				</div>
				<button onClick={() => go("/password")}><KeyIcon size={16} />{t("Đổi mật khẩu")}</button>
				<button onClick={onLogout}><SignOutIcon size={16} />{t("Đăng xuất")}</button>
			</Menu>
		</header>
	);
}

function Search({ route }: { route: Route }) {
	const [typed, setTyped] = useState(route.q);
	const [filtering, setFiltering] = useState(false);
	const box = useRef<HTMLInputElement>(null);
	useEffect(() => setTyped(route.q), [route.q]);
	useShortcuts({ "/": () => box.current?.focus() });
	// Searching looks everywhere; the quick filters stay.
	const search = (q: string, replace = false) => go(mailPath({ folder: route.folder === "drafts" ? "inbox" : route.folder, domain: route.domain, filter: route.filter, q }), replace);
	useEffect(() => {
		if (typed.trim() === route.q) return;
		const timer = setTimeout(() => search(typed.trim(), route.q !== ""), 350);
		return () => clearTimeout(timer);
	}, [typed]);

	return (
		<div className="search">
			<MagnifyingGlassIcon size={18} />
			<input ref={box} type="search" aria-label={t("Tìm thư")} placeholder={touch ? t("Tìm thư") : route.dash ? t("Tìm trong thư của {section}") : t("Tìm trong tất cả thư")} value={typed} onChange={(e) => setTyped(e.target.value)} />
			<button className="icon" aria-label={t("Lọc chi tiết")} title={t("Lọc chi tiết")} aria-expanded={filtering} onClick={() => setFiltering(!filtering)}><SlidersHorizontalIcon size={18} /></button>
			{filtering && <button className="outside" aria-hidden="true" tabIndex={-1} onClick={() => setFiltering(false)} />}
			{filtering && <FilterPanel q={route.q} onSearch={search} onClose={() => setFiltering(false)} />}
		</div>
	);
}
