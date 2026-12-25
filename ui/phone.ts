import type { MouseEvent } from "react";
import { t } from "./i18n";
import type { Shell } from "./shell";

/** A finger: a field that takes the focus by itself would open the keyboard over half the screen. */
export const touch = matchMedia("(pointer: coarse)").matches;

// What the keyboard leaves to be seen: on iOS it lies over the page, which keeps its height. Read by the CSS.
const seen = window.visualViewport;
function measure() {
	if (!seen || seen.scale > 1.01) return;
	document.documentElement.style.setProperty("--seen-height", `${seen.height}px`);
	document.documentElement.style.setProperty("--seen-top", `${seen.offsetTop}px`);
}
seen?.addEventListener("resize", measure);
seen?.addEventListener("scroll", measure);
measure();

/** On the home screen of an iPhone a file would open in place of the app, without a way back: there the share sheet opens it or saves it. */
export async function saveFile(event: MouseEvent, url: string, name: string, { ask, notify }: Shell): Promise<void> {
	if (!(navigator as { standalone?: boolean }).standalone) return;
	event.preventDefault();
	try {
		const response = await fetch(url);
		if (!response.ok) throw new Error();
		const blob = await response.blob();
		// iOS shares only right after a tap, and reading the file may have taken too long for the first one.
		if ((await ask({ title: name, text: t("Tệp đã tải xong."), action: t("Mở hoặc lưu") })) === null) return;
		await navigator.share({ files: [new File([blob], name, { type: blob.type })] });
	} catch (e) {
		if ((e as Error).name !== "AbortError") notify(t("Chưa mở được tệp. Thử lại, hoặc mở {app} bằng Safari."));
	}
}

/** Whether this is the app on a home screen, and the site has a newer version than the one that runs. */
export async function renewed(): Promise<boolean> {
	const running = document.querySelector<HTMLScriptElement>('script[src^="/assets/"]')?.getAttribute("src");
	if (!running || !matchMedia("(display-mode: standalone)").matches) return false;
	const page = await fetch("/", { cache: "no-store" }).then((answer) => (answer.ok ? answer.text() : ""), () => "");
	return page.includes("/assets/") && !page.includes(running);
}

const FAR = 60; // px of the indicator, at which letting go reloads
/** Pulling a list down at its top reloads it: the app on a home screen has no reload button. The CSS shows it by --pull (.pull). Answers how to stop. */
export function pullToReload(box: HTMLElement, reload: () => Promise<unknown>): () => void {
	let from: { x: number; y: number } | null = null;
	let far = 0;
	let busy = false;
	const show = (px: number) => { far = px; box.style.setProperty("--pull", String(px)); };
	const start = ({ touches }: TouchEvent) => { from = !busy && touches.length === 1 && box.scrollTop <= 0 ? { x: touches[0]!.clientX, y: touches[0]!.clientY } : null; };
	const move = (event: TouchEvent) => {
		if (!from) return;
		const [x, y] = [event.touches[0]!.clientX - from.x, event.touches[0]!.clientY - from.y];
		if (!far && !x && !y) return;
		if (!far && (y <= 0 || Math.abs(x) > y)) return void (from = null); // scrolling, or a swipe to the side
		if (event.cancelable) event.preventDefault(); // from the first move on, or iOS takes the gesture for its own
		box.classList.add("pulling");
		show(Math.max(1, Math.min(90, y * 0.45)));
	};
	const end = async () => {
		if (!from || busy) return;
		from = null;
		box.classList.remove("pulling");
		if (far < FAR) return show(0);
		busy = true;
		box.classList.add("reloading");
		show(48);
		await Promise.all([reload(), new Promise((done) => setTimeout(done, 500))]); // long enough to be seen
		box.classList.remove("reloading");
		show(0);
		busy = false;
	};
	box.addEventListener("touchstart", start, { passive: true });
	box.addEventListener("touchmove", move, { passive: false });
	box.addEventListener("touchend", end);
	box.addEventListener("touchcancel", end);
	return () => {
		box.removeEventListener("touchstart", start);
		box.removeEventListener("touchmove", move);
		box.removeEventListener("touchend", end);
		box.removeEventListener("touchcancel", end);
	};
}
