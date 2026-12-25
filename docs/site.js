const $ = (id) => document.getElementById(id);
const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;

// Light or dark: as the system, until the button is pressed.
$("theme").addEventListener("click", () => {
	const root = document.documentElement;
	const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
	root.dataset.theme = dark ? "light" : "dark";
	try { localStorage.setItem("theme", root.dataset.theme); } catch {}
});

$("copy").addEventListener("click", async () => {
	await navigator.clipboard.writeText($("commands").textContent);
	$("copy").textContent = "Copied";
	setTimeout(() => ($("copy").textContent = "Copy"), 2000);
});

// The sample inbox. Nothing here is real and nothing is sent anywhere.
const DOMAINS = ["lakeside-pottery", "garden-lane", "north-books", "bike-yard", "studio-fern"];
const BOXES = [["Inbox", "Tray"], ["Customers", "User"], ["Orders", "Package"], ["Payments", "CreditCard"], ["Updates", "Bell"], ["Promotions", "Megaphone"]];
const MAILS = [
	{ domain: 0, to: "hello", box: "Customers", from: "Maya Lind", mail: "maya@post.example", time: "16:07", unread: true, subject: "A bowl to match the blue set?", text: ["Hi there,", "I bought the blue breakfast set last spring and we love it. Do you have a serving bowl in the same glaze?", "It would be a present, so Thursday would be great.", "Maya"] },
	{ domain: 2, to: "orders", box: "Orders", from: "Marketplace", mail: "no-reply@market-place.example", time: "15:52", unread: true, subject: "New order #20817: 2 items", text: ["You have a new order. Please send it within two days.", "1 × The Lighthouse Years, hardcover", "1 × Atlas of Small Islands"] },
	{ domain: 1, to: "support", box: "Customers", from: "Ines Duarte", mail: "ines@post.example", time: "15:31", unread: true, subject: "Watering can arrived dented", text: ["Hello,", "The watering can came today, but the spout is dented and it drips. Could you send another one?", "Thank you, Ines"] },
	{ domain: 3, to: "hello", box: "Customers", from: "Tom Becker", mail: "tom@post.example", time: "14:20", subject: "Do you service e-bikes?", text: ["Hi,", "My e-bike needs new brake pads before the weekend. Do you do that, and do I need an appointment?", "Tom"] },
	{ domain: 0, to: "billing", box: "Payments", from: "Pay Desk", mail: "payouts@pay-desk.example", time: "13:05", subject: "Your payout is on its way", text: ["We sent 482.10 USD to your bank account.", "It usually arrives within two working days."] },
	{ domain: 4, to: "studio", box: "Customers", from: "Noor Haddad", mail: "noor@post.example", time: "11:48", subject: "Logo for a small bakery", text: ["Hello,", "We open a bakery in March and need a logo and a sign for the window. Would you have time for a call this week?", "Noor"] },
	{ domain: 1, to: "orders", box: "Orders", from: "Parcel Post", mail: "track@parcel-post.example", time: "10:15", subject: "Order #10482 has shipped", text: ["The parcel has left our depot and should arrive tomorrow between 9 and 12."] },
	{ domain: 3, to: "admin", box: "Updates", from: "Cloud Host", mail: "security@cloud-host.example", time: "09:32", subject: "New sign-in to your account", text: ["A new device signed in to your account.", "If this was you, there is nothing to do."] },
	{ domain: 2, to: "hello", box: "Promotions", from: "Paper Trends", mail: "news@paper-trends.example", time: "08:00", subject: "20% off all notebooks this week", text: ["Our winter sale has started. Stock up on notebooks until Sunday."] },
];
let domain = null;
let box = "Inbox";
let open = MAILS[0];

const address = (mail) => `${mail.to}@${DOMAINS[mail.domain]}.example`;
const fits = (mail, inBox = box) => (domain === null || mail.domain === domain) && (inBox === "Inbox" || mail.box === inBox);

function draw() {
	const shown = MAILS.filter((mail) => fits(mail));
	if (!shown.includes(open)) open = shown[0] ?? null;
	$("domains").innerHTML = DOMAINS.map((name, i) => `<button type="button" data-domain="${i}" class="d${i}" aria-pressed="${domain === i}">${name}.example</button>`).join("");
	$("boxes").innerHTML = BOXES.map(([name, sign]) => {
		const count = MAILS.filter((mail) => fits(mail, name)).length;
		return `<button type="button" data-box="${name}" aria-pressed="${box === name}">${icon(sign)}${name}<span>${count || ""}</span></button>`;
	}).join("");
	$("boxname").textContent = box;
	$("shown").textContent = domain === null ? "All domains" : `${DOMAINS[domain]}.example`;
	$("mails").innerHTML = shown.map((mail) => `<button type="button" data-mail="${MAILS.indexOf(mail)}" aria-pressed="${mail === open}"${mail.unread ? ' class="unread"' : ""}>
		<b>${mail.from}</b><time>${mail.time}</time><span>${mail.subject}</span><small class="d${mail.domain}">${address(mail)}</small></button>`).join("") || '<p class="none">No mail here.</p>';
	$("reader").innerHTML = open ? `<button type="button" class="back">${icon("ArrowLeft")}Back</button>
		<h2>${open.subject}</h2>
		<div class="who"><u>${open.from[0]}</u><p><b>${open.from}</b> <span>${open.mail}</span><br>to ${address(open)}</p></div>
		<div class="body">${open.text.map((line) => `<p>${line}</p>`).join("")}</div>
		<p class="reply">${icon("ArrowBendUpLeft")}<span>Your answer leaves from <b>${address(open)}</b></span></p>` : "";
}

$("domains").addEventListener("click", ({ target }) => {
	const at = target.closest("[data-domain]")?.dataset.domain;
	if (at === undefined) return;
	domain = domain === Number(at) ? null : Number(at);
	box = "Inbox";
	$("app").classList.remove("reading");
	redraw(`[data-domain="${at}"]`);
});
$("app").addEventListener("click", ({ target }) => {
	const button = target.closest("button");
	if (!button) return;
	if (button.dataset.box) {
		box = button.dataset.box;
		redraw(`[data-box="${box}"]`);
	} else if (button.dataset.mail) {
		open = MAILS[button.dataset.mail];
		open.unread = false;
		$("app").classList.add("reading");
		redraw(`[data-mail="${button.dataset.mail}"]`);
	} else {
		$("app").classList.remove("reading");
		document.querySelector("#mails [aria-pressed=true]")?.focus({ preventScroll: true });
	}
});
/** Draws again and keeps the keyboard where it was; on a phone the opened mail covers the list. */
function redraw(selector) {
	draw();
	const place = document.querySelector(selector);
	(place?.offsetParent ? place : $("reader")).focus({ preventScroll: true });
}

// From every domain a line into the one inbox, with a mail on its way now and then.
$("lines").innerHTML = DOMAINS.map((_, i) => {
	const x = 100 + i * 200;
	const path = `M${x} 0C${x} 62 500 34 500 96`;
	return `<path d="${path}"/><circle r="5" class="d${i}"><animateMotion dur="3.6s" begin="-${[0, 1.5, 0.7, 2.6, 2][i]}s" repeatCount="indefinite" path="${path}" calcMode="spline" keyTimes="0;1" keySplines=".5 0 .6 1"/></circle>`;
}).join("");
draw();
