import { searchable } from "./text";

/** Those a mail is sorted into by itself; people add others (table categories). */
export type Category = "person" | "order" | "finance" | "notice" | "promo";

/** Buyers write through these: the marketplaces hide their own address. */
const BUYER = /@marketplace\.amazon\.[a-z.]+$|@members\.ebay\.[a-z.]+$|@(?:messages?|convos?)\.etsy\.com$/;
/** Companies whose mail is never from a buyer, whatever the address looks like. */
const COMPANY = /[@.](?:amazon|ebay|etsy|temu|tiktok|tiktok-for-business|aliexpress|alibaba|shopify|shopifyemail|faire|wayfair|rangeme|paypal|stripe|intuit|xero|americanexpress|capitalone|pnc|chase|dave|google|microsoft|onedrive|apple|ups|fedex|usps|dhl|shiphero|docusign|godaddy|dnb|cscglobal|wyregisteredagent|biberk|service-now)\.(?:com|net|org|ca|de|fr|vn|co\.[a-z]{2}|com\.[a-z]{2})$/;
/** A name made to look like a carrier or marketplace: orders-dhls.com. */
const LOOKALIKE = /@.*(?:dhl|usps|fedex|amazon|paypal|shop[il][fl]y|shoplfy)[^@]*$/;
const MACHINE = /^(?:.*[._+-])?(?:no-?_?reply|do-?_?not-?_?reply|do\.not\.reply|notifications?|notify|alerts?|mailer(?:-daemon)?|nmailserver|postmaster|bounces?|automated|auto-confirm|updates?|news(?:-?letters?)?|marketing|promo(?:tions?)?|deals|offers|campaigns?|statements?)(?:[._+-].*)?@/;
/** Sent from a part of a domain set up for mailings: e.shop.com, email.shop.com. */
const MAILINGS = /@(?:e|em|email|mail|mailer|news|newsletter|mkt|mktg|marketing|comms|engage|hello|notice|notifications?|notify|updates?|welcome|customers?|transaction|deals|messages|no-reply|t|g)\d*\.[^.]+\.[a-z.]+$/;
const FREE = /@(?:gmail|outlook|hotmail|yahoo|aol|icloud|proton|msn|live|ymail|gmx|163|126|qq)\.[a-z.]+$/;
const UNSUBSCRIBE = /unsubscribe|opt[ -]?out of|manage (?:your )?(?:email )?preferences|huy dang ky/;

// All matched without accents, so the Vietnamese ones are written that way.
const SECURITY = /\b(?:verification|verify|security|one.time|otp|sign.?in|log.?in|password|passcode|2fa|is your code|new device|ma xac (?:minh|nhan|thuc)|mat khau|dang nhap|bao mat)\b/;
/** The state of an account, a case, a public bid. */
const ACCOUNT = /\b(?:case #?\d+|dispute case|support case|polic(?:y|ies)|terms of (?:service|use)|suspen\w+|terminated|deactivat\w+|unpublish\w+|reinstat\w+|violations?|compliance|trademark|copyright claim|infring\w+|certificat\w+|inform act|low stock|solicitation|addendum|invitation (?:for|to) bid|bid (?:invitation|opportunity|notice)|under review|additional information|has been confirmed|(?:daily|weekly|monthly) (?:summary|update|report|snapshot))\b/;
/** What only counts as a notice from a marketplace, a carrier, a bank or the domain itself; others advertise with it. */
const STATE = /\b(?:not meeting|rate (?:is|needs)|standards?|performance|listings?|capacity|alert|action (?:is )?(?:required|needed)|items? removed|release notes|requirements|documentation|moderate|your site|seller status|review activity)\b/;
const PAID = /\b(?:money is on its way|received a payment|payment (?:transferred|received)|payout (?:sent|initiated|is on))\b/;
const FINANCE = /\b(?:invoices?|payments?|payouts?|paid|receipt|billing|statement|refund(?:s|ed)?|refund\(s\)|deposit|transfer|tax(?:es)?|money is on its way|hoa don|thanh toan|hoan tien|chuyen khoan|sao ke|bien lai)\b/;
const ORDER = /\b(?:orders?|purchase|shipments?|shipping|shipped|deliver(?:y|ed)|package|parcel|tracking|returns?|cancel(?:led|ed|lation)?|don hang|giao hang|van don|kien hang|tra hang|huy don)\b/;
/** An order with its number: about one order, not about ordering. */
const ONE_ORDER = /\border\s?(?:#|no\.?|number)?\s?[a-z]{0,3}-?\d{4,}|^shipped\b/;
const PROMO = /\b(?:sale|deals?|offers?|coupon|discount|promo(?:tion)?|save|savings|newsletter|webinar|free trial|gift card|rewards?|ad credits?|black friday|cyber monday|last chance|plan your|khuyen mai|giam gia|uu dai)\b|\d\s?% off|\$\d+ off/;

/** People who sell something to a shop they do not know. */
const PITCH = new RegExp([
	/\b(?:guest post|backlinks?|link building|seo (?:services?|audit|expert|proposal|agency)|rank(?:ing)? (?:your|on google)|lead generation|(?:contact|email|buyers?) (?:list|database)|contacts? database)\b/,
	/\b(?:web ?site|web|app|mobile|software) (?:re)?(?:design|develop(?:ment|er)s?|offer)\b|\b(?:android|ios) (?:or|and|&) (?:ios|android)\b|\bapp idea\b|\bdevelop(?:ing)? (?:an? )?(?:mobile )?app/,
	/\b(?:business|merchant|working capital|sba)(?: 7\(a\))? (?:loans?|funding|advance)\b|\bworking capital\b|\bfunding (?:for|options)\b|\bfamily.office\b|\b(?:sell|selling|buy|purchase|acquir\w+) your (?:amazon )?(?:business|store|brand)\b/,
	/\b(?:we are|we're|as|i am|i'm|this is)\b[^.]{0,80}\b(?:manufacturer|factory|supplier|distributor|agency|freight forwarder|estimating company)\b|\b(?:our|china|professional|leading) (?:factory|manufacturer|supplier)\b|\blow moq\b|\bmoq\b/,
	/\bcustom (?:printing|packaging|boxes|paper|logo)\b|\b(?:product|packaging) (?:boxes|packaging)\b|\b(?:in stock|surplus equipment|for sale|wts)\b.{0,40}\b(?:ciena|cisco|netapp|warehouses?)\b/,
	/\b(?:introduce you to|put your (?:company|brand) in front|(?:possible|potential) (?:fits|clients)|new clients|staff augmentation|remote developers?|ai (?:agents|developers)|virtual assistants?|market report|video ad creatives?)\b/,
	/\b(?:hope this (?:e-?mail|message) finds you|following up on my (?:previous|last|earlier)|follow-?up on my (?:earlier|previous|last)|in case my last e-?mail|my last (?:note|e-?mail)|quick (?:question|thought|follow-?up) (?:about|on|for)|worth a (?:quick )?(?:call|chat)|book a (?:call|demo)|sorry for disturbing)\b/,
	/\b(?:(?:just|wanted to) (?:follow(?:ing|ed)? up|circle back)|if we (?:could|connected|introduced)|i (?:was on|checked|visited|came across) your (?:web ?site|store)|buyer conversations|e-?mails? list|attendees|dear buyer|(?:is )?pleased to offer|price list|private family offices|credit funds)\b/,
].map((part) => part.source).join("|"));
/** Miracle cures, blackmail, prizes. */
const JUNK = /\b(?:neuropathy|alzheimer'?s?|dementia|memory loss|blood sugar|blood pressure|diabetes|copd|arterial plaque|prostate|wrinkle|weight loss|vicks|illuminati|you got recorded|elon musk|wellness kit)\b/;
/** The bills and shared documents that are only ever sent to steal. */
const SCAM = /\b(?:geek ?squad|norton ?life ?lock|webroot|mcafee|new message received for|document to review|secured? (?:encrypted )?(?:document|message)|encrypted message)\b/;
/** Words of somebody who bought something: not a pitch, however it is written. */
const BOUGHT = /\b(?:my|our) (?:order|refund|return|package|parcel|purchase|item)\b|\bi (?:ordered|bought|purchased)\b/;
/** A well-known company, but written from a free address; or a demand no shop gets by mail. */
const FAKE = /\b(?:geek squad|norton|mcafee|paypal|amaz[o0]n|coinbase|bitcoin|btc|crypto|token|debt collection|agent invoice|antivirus|pc maintenance|subscription|membership|purchase receipt|payment has been)\b/;
/** Invisible characters between letters: hides words from filters. */
const HIDDEN = /[\u200b-\u200d\u2060\ufeff\ufe0f\u00ad]/g;
const FOREIGN = /[\u3040-\u30ff\u3400-\u9fff]/g;

export interface Classified {
	from: string | null;
	subject: string | null;
	text: string | null;
	html?: string | null;
	/** Domain it was sent to. */
	domain?: string;
	headers: { key: string; value: string }[];
	answersUs: boolean;
}

/** What a mail is about, from its sender, its headers and its words. Nothing is sent anywhere. */
export function classify(mail: Classified): Category {
	const header = (key: string) => mail.headers.find((h) => h.key === key)?.value.trim().toLowerCase() ?? "";
	const from = (mail.from ?? "").toLowerCase();
	const subject = searchable(mail.subject ?? "").trim();
	const start = searchable((mail.text ?? "").slice(0, 2000)).replace(/\s+/g, " ");
	const autoSubmitted = header("auto-submitted");
	// A customer who answers a mail quotes its footer too.
	const answer = mail.answersUs || /^(?:re|fwd?|aw|tr):/.test(subject);
	const list = !!header("list-unsubscribe") || !!header("list-id") || /^(?:bulk|list|junk)/.test(header("precedence")) || (!answer && (UNSUBSCRIBE.test((mail.text ?? "").slice(-3000).toLowerCase()) || UNSUBSCRIBE.test((mail.html ?? "").slice(-20_000).toLowerCase())));

	if (BUYER.test(from) && !list) return "person";
	const company = COMPANY.test(from);
	const own = !!mail.domain && from.endsWith(`@${mail.domain}`);
	const machine = list || company || MACHINE.test(from) || MAILINGS.test(from) || (autoSubmitted !== "" && !autoSubmitted.startsWith("no"));
	if (!machine) {
		if (mail.answersUs) return "person";
		const words = `${subject} . ${start}`;
		if (LOOKALIKE.test(from) || JUNK.test(subject) || SCAM.test(words) || (PITCH.test(words) && !BOUGHT.test(words))) return "promo";
		if ((subject.match(FOREIGN)?.length ?? 0) > 3 || ((mail.subject ?? "").replace(/\p{Extended_Pictographic}\ufe0f?/gu, "").match(HIDDEN)?.length ?? 0) > 1) return "promo";
		if (FREE.test(from) && FAKE.test(subject)) return "promo";
		if (own && (ACCOUNT.test(subject) || STATE.test(subject) || subject.startsWith("["))) return "notice";
		return !/^re:|refund/.test(subject) && !BOUGHT.test(words) && FINANCE.test(subject) ? "finance" : "person";
	}
	// Nobody runs a mailing list or a billing desk from a free address.
	if (JUNK.test(subject) || (list && FREE.test(from))) return "promo";
	if (SECURITY.test(subject)) return "notice";
	if (ONE_ORDER.test(subject)) return "order";
	if (PAID.test(subject)) return "finance";
	if (ACCOUNT.test(subject) && (company || !PROMO.test(subject))) return "notice";
	if (company && STATE.test(subject) && !ORDER.test(subject)) return "notice";
	if (PROMO.test(subject) && (list || !ORDER.test(subject))) return "promo";
	if (FINANCE.test(subject)) return "finance";
	if (ORDER.test(subject)) return "order";
	return list ? "promo" : "notice";
}
