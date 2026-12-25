import { createContext, useContext, useEffect, useRef } from "react";
import { locale, t } from "./i18n";
import type { DomainCount, Kind, Label, Me, Mode } from "./types";

export interface Question {
	title: string;
	text?: string;
	action: string;
	danger?: boolean;
	/** Asks for a text, starting with this one. */
	input?: string;
	maxLength?: number;
}

export interface Shell {
	me: Me;
	/** Those with mail. */
	domains: DomainCount[];
	labels: Label[];
	kinds: Kind[];
	/** Grows whenever mail may have changed: read lists and counts again. */
	version: number;
	refresh(): void;
	notify(text: string, undo?: () => void): void;
	/** The text typed ("" without input), or null when cancelled. */
	ask(question: Question): Promise<string | null>;
	compose(input: { mode: Mode; original_id?: number; domain?: string } | { draft: string }): void;
}

export const ShellContext = createContext<Shell>(null!);
export const useShell = () => useContext(ShellContext);

/** The mail being dragged from a list, for the places in the menu it can be dropped on. move: a folder or "label-<id>". */
export const dragged: { current: { move(to: string): void; categorise(category: string): void } | null } = { current: null };

/** Single keys, except while writing or in a dialog or menu. */
export function useShortcuts(keys: Record<string, () => void>): void {
	const latest = useRef(keys);
	latest.current = keys;
	useEffect(() => {
		const press = (e: KeyboardEvent) => {
			const run = latest.current[e.key];
			if (!run || e.ctrlKey || e.metaKey || e.altKey || document.querySelector("dialog[open]")) return;
			if (e.target instanceof Element && e.target.closest("input:not([type=checkbox]), textarea, select, [contenteditable], .composer, .menu-list")) return;
			e.preventDefault();
			run();
		};
		addEventListener("keydown", press);
		return () => removeEventListener("keydown", press);
	}, []);
}

const NAMES: Record<string, string> = { inbox: t("Hộp thư đến"), starred: t("Có sao"), sent: t("Đã gửi"), drafts: t("Thư nháp"), archive: t("Lưu trữ"), spam: "Spam", trash: t("Thùng rác") };
/** "label-3" → 3; a folder → null. */
export const labelId = (to: string) => Number(/^label-(\d+)$/.exec(to)?.[1]) || null;
/** Of a folder, or a label as "label-<id>". */
export const placeName = (id: string, labels: Label[]) => NAMES[id] ?? labels.find((l) => l.id === labelId(id))?.name ?? t("Nhãn");

export function shortTime(iso: string): string {
	const date = new Date(iso);
	return date.toDateString() === new Date().toDateString()
		? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
		: date.toLocaleDateString(locale, { day: "2-digit", month: "2-digit" });
}
/** The heading a mail stands under in a list. */
export function dayGroup(iso: string): string {
	const midnight = new Date().setHours(0, 0, 0, 0);
	const time = Date.parse(iso);
	return time >= midnight ? t("Hôm nay") : time >= midnight - 86_400_000 ? t("Hôm qua") : time >= midnight - 6 * 86_400_000 ? t("7 ngày qua") : t("Cũ hơn");
}
export const longTime = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
export const fileSize = (bytes: number) => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);
