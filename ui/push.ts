import { api } from "./api";

/** New mail told by this browser, also while the app is closed. What to tell is kept here, like the look. */
export type PushState = "unsupported" | "blocked" | "off" | "on";
export interface Wanted {
	/** "" = both sections. */
	section: "" | "mail" | "dash";
	/** Only mail of customers. */
	people: boolean;
}

const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const subscription = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ?? null;

export function wanted(): Wanted {
	const section = localStorage.getItem("push-section");
	return { section: section === "mail" || section === "dash" ? section : "", people: localStorage.getItem("push-people") === "1" };
}

const register = (on: PushSubscription) => {
	const { section, people } = wanted();
	return api.subscribe({ ...on.toJSON(), dash: section ? Number(section === "dash") : null, category: people ? "person" : null });
};

export async function pushState(): Promise<PushState> {
	if (!supported) return "unsupported";
	if (Notification.permission === "denied") return "blocked";
	return Notification.permission === "granted" && (await subscription()) ? "on" : "off";
}

export async function enablePush(): Promise<PushState> {
	if ((await Notification.requestPermission()) !== "granted") return pushState();
	await navigator.serviceWorker.register("/sw.js");
	const { pushManager } = await navigator.serviceWorker.ready;
	const { key } = await api.pushKey();
	await register(await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
	return "on";
}

export async function setWanted({ section, people }: Wanted): Promise<void> {
	localStorage.setItem("push-section", section);
	localStorage.setItem("push-people", people ? "1" : "");
	const on = await subscription();
	if (on) await register(on);
}

/** Also before logging out: who logs in here next has not asked for it. */
export async function disablePush(): Promise<void> {
	const on = supported && (await subscription());
	if (!on) return;
	await on.unsubscribe();
	await api.unsubscribe();
}

const TOLD_MS = 5 * 60_000; // older: the app was not opened by that click
/** The page of the notification that was clicked (ui/public/sw.js), once. */
export async function toldPage(): Promise<string | null> {
	if (!("caches" in window) || !(await caches.has("told"))) return null;
	const kept = await (await caches.open("told")).match("/told");
	// Who deletes it goes there: this runs on several occasions at once.
	if (!kept || !(await caches.delete("told"))) return null;
	const { url, at } = await kept.json();
	return Date.now() - at < TOLD_MS ? url : null;
}

/** When the app opens: the server forgets a browser when its session ends, for instance by a new password elsewhere. */
export async function keepPush(): Promise<void> {
	const on = supported && Notification.permission === "granted" && (await subscription());
	if (on) await register(on);
}
