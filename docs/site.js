// The picture of the app in light or dark.
const picture = document.getElementById("picture");
const buttons = [...document.querySelectorAll("[data-picture]")];
for (const button of buttons) {
	button.addEventListener("click", () => {
		picture.src = button.dataset.picture;
		for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
	});
}

// A domain typed in takes the middle cell. Nothing is sent anywhere.
const field = document.getElementById("domain");
const cell = document.getElementById("cell");
const answer = document.getElementById("answer");
const first = answer.textContent;
function show() {
	const domain = field.value.trim().toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, "").replace(/[/?#].*$/, "").replace(/^.*@/, "");
	const good = /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(domain);
	cell.textContent = good ? domain : "yours";
	cell.classList.toggle("filled", good);
	answer.textContent = good ? `hello@${domain}, orders@${domain}, any-name@${domain}: all in one inbox.` : first;
}
field.addEventListener("input", show);
document.getElementById("try").addEventListener("submit", (event) => event.preventDefault());
