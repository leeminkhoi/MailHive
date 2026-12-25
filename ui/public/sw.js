// Shows the pushes of src/push.ts, also when no page is open. It keeps nothing offline.
addEventListener("install", () => skipWaiting());
addEventListener("activate", (event) => event.waitUntil(clients.claim()));

const pages = () => clients.matchAll({ type: "window", includeUncontrolled: true });

addEventListener("push", (event) => {
	const { title, body, url } = event.data.json();
	event.waitUntil(Promise.all([
		registration.showNotification(title, { body, icon: "/icon-192.png", tag: url, data: url }),
		pages().then((all) => all.forEach((page) => page.postMessage({ refresh: true }))),
	]));
});

addEventListener("notificationclick", (event) => {
	event.notification.close();
	const url = event.notification.data;
	event.waitUntil((async () => {
		// Also left for the page to find (ui/push.ts): iOS opens the app at its start page whatever is asked for, and a page
		// that sleeps or is just loading again misses the message.
		await (await caches.open("told")).put("/told", new Response(JSON.stringify({ url, at: Date.now() }))).catch(() => {});
		const [page] = await pages();
		if (!page) return clients.openWindow(url);
		await page.focus().catch(() => {});
		page.postMessage({ open: url }); // without loading it again: a mail may be being written there
	})());
});
