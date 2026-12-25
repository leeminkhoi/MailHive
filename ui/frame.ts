const MAX_HEIGHT = 30_000;
const MIN_ZOOM = 0.5; // smaller cannot be read: the rest is scrolled sideways
const PHONE = 480;

// break-word, not anywhere: "anywhere" lets the columns of a table shrink to one letter.
// The grey of img is for the text in place of a blocked picture: it can be read on white and on the dark background some mails have.
// Always light: "light" for browsers that do not know "only". The :not() makes it stronger than what a mail says about itself.
const STYLE = `*:not(#_#_){color-scheme:light!important;color-scheme:light only!important}body{margin:0;display:flow-root;font:14px/1.6 system-ui,sans-serif;color:#17191c;overflow-wrap:break-word}
img{max-width:100vw;color:#737b86}img:not([width]):not([style*=width]){max-width:100%;height:auto}blockquote{color:#5c636b}pre{white-space:pre-wrap}
.fluid :is(table,div,img){max-width:100%!important;min-width:0!important}.fluid :is(td,th){min-width:0!important}.fluid table[width]:not([width*="%"]){width:100%!important}.fluid img{height:auto!important}`;

/** The document of the frame a mail is shown in. */
export function page(html: string, images: boolean): string {
	const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:${images ? " https:" : ""}`;
	// Our page is always light: the dark style of a mail would put white text on it when the computer is in dark mode.
	const light = html
		.replace(/<meta\b[^>]*color-scheme[^>]*>/gi, "")
		.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi, (_, scheme: string) => (scheme.toLowerCase() === "dark" ? "(max-width:0px)" : "(min-width:0px)"));
	return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>${STYLE}</style>${light}`;
}

/**
 * The frame as high as its mail, so the page has one scrollbar, and a mail made wider than the frame shrunk into it. On a
 * phone its tables are first let go of their fixed widths, so there is less to shrink.
 */
export function fit(frame: HTMLIFrameElement): void {
	const root = frame.contentDocument?.documentElement;
	const body = frame.contentDocument?.body;
	if (!root || !body) return;
	// Without scrollbars while measuring: they take width, and the mail would be laid out narrower than it is shown.
	const scroll = (x: string, y: string) => { for (const [name, value] of [["overflow-x", x], ["overflow-y", y]] as const) root.style.setProperty(name, value, "important"); };
	scroll("hidden", "hidden");
	root.classList.remove("fluid");
	body.style.zoom = "";
	frame.style.height = "0";
	const width = frame.clientWidth;
	const wide = () => root.scrollWidth > width + 1;
	if (width < PHONE && wide()) root.classList.add("fluid");
	let zoom = 1;
	for (let i = 0; i < 8 && wide() && zoom > MIN_ZOOM; i++) {
		zoom = Math.max(MIN_ZOOM, (zoom * width) / root.scrollWidth);
		body.style.zoom = String(zoom);
	}
	const height = root.scrollHeight + 2;
	const sideways = wide();
	// Room for the bar at the bottom, or it would cover the last line.
	frame.style.height = `${Math.min(MAX_HEIGHT, height + (sideways ? 18 : 0))}px`;
	scroll(sideways ? "auto" : "hidden", height > MAX_HEIGHT ? "auto" : "hidden");
}
