export type Role = "admin" | "all" | "domains" | "labels";

export interface Me {
	email: string;
	name: string;
	role: Role;
	mustChange: boolean;
	canSend: boolean;
}
export interface DomainCount {
	domain: string;
	/** 1 = mail of the Dash; a domain can have both. */
	dash: number;
	total: number;
	unread: number;
}
export interface Label {
	id: number;
	name: string;
	color: string;
	unread: number;
}
export interface Kind {
	key: string;
	name: string;
}
/** A sender whose category was corrected. domain "" = every domain; category "" = none. */
export interface SenderRow {
	from_address: string;
	domain: string;
	category: string;
}
export interface Folders {
	labels: Label[];
	/** The categories. */
	kinds: Kind[];
	unread: Record<string, number>;
	/** Unread in the inbox. */
	categories: Record<string, number>;
	drafts: number;
}
/** A mail in a list: no bodies. */
export interface EmailItem {
	id: number;
	domain: string;
	folder: string;
	category: string | null;
	outgoing: number;
	read: number;
	starred: number;
	to_address: string;
	from_address: string | null;
	from_name: string | null;
	subject: string | null;
	preview: string | null;
	attachment_count: number;
	failed: number;
	received_at: string;
}
export interface EmailRow extends EmailItem {
	thread_count: number;
	thread_unread: number;
	people: string[]; // "" = us
	has_draft: number;
	labels: number[];
}
export interface Email extends Omit<EmailItem, "preview" | "attachment_count"> {
	to_list: string | null;
	cc_list: string | null;
	bcc_list: string | null;
	/** What the sender calls the people in To and Cc, by address. */
	names: Record<string, string>;
	text_body: string | null;
	html_body: string | null;
	attachments: { name: string; type: string; size: number; contentId: string | null }[];
}
export interface EmailPage {
	emails: EmailRow[];
	nextCursor: string | null;
}
export interface Thread {
	emails: EmailItem[];
	labels: number[];
	drafts: { id: string; to_list: string; preview: string; updated_at: string }[];
}
export interface Change {
	ids: number[];
	/** Every mail of their conversations. */
	thread?: boolean;
	/** Only those in this folder. */
	from?: string;
	read?: boolean;
	starred?: boolean;
	folder?: string;
}

export type Mode = "new" | "reply" | "reply_all" | "forward";
export interface DraftFile {
	id: string;
	name: string;
	size: number;
}
export interface DraftText {
	from_address: string;
	to_list: string;
	cc_list: string;
	bcc_list: string;
	subject: string;
	html: string;
	text: string;
	quote: boolean;
}
export interface Draft extends DraftText {
	id: string;
	mode: Mode;
	original_id: number | null;
	attachments: DraftFile[];
	sending_at: string | null;
}
export interface DraftRow {
	id: string;
	from_address: string;
	to_list: string;
	subject: string;
	preview: string;
	attachment_count: number;
	sending_at: string | null;
	updated_at: string;
}
export interface Sender {
	domain: string;
	name: string | null;
	local: string | null;
	signature: string;
}

export interface UserInput {
	email: string;
	name: string;
	role: Role;
	domains: string[];
	/** Ids: also conversations with these, of any domain. */
	labels: number[];
	disabled: boolean;
	canSend: boolean;
}
export interface UserRow extends UserInput {
	id: number;
}

export interface RuleInput {
	from_text: string;
	to_text: string;
	subject_text: string;
	words: string;
	has_file: boolean;
	/** archive (= not in the inbox), spam or trash. */
	folder: string | null;
	label_id: number | null;
	category: string | null;
	star: boolean;
	mark_read: boolean;
	enabled: boolean;
}
export interface RuleRow extends Omit<RuleInput, "has_file" | "star" | "mark_read" | "enabled"> {
	id: number;
	has_file: number;
	star: number;
	mark_read: number;
	enabled: number;
}

/** What it fits in the inbox now; the newest five. */
export interface RulePreview {
	count: number;
	emails: Pick<EmailItem, "id" | "from_address" | "subject" | "received_at">[];
}

export type Receives = "mailhive" | "dash" | "worker" | "forward" | "drop" | "off";

export interface DomainRow {
	domain: string;
	forward_to: string | null;
	/** Where a domain that is new here forwards to, unless told otherwise. */
	default_forward: string;
	routing: number | null;
	receives: Receives | null;
	target: string | null;
	sending: "on" | "off" | "none" | null;
	sending_error: string | null;
	error: string | null;
	checked_at: string | null;
	sender_name: string | null;
	sender_local: string | null;
	signature: string | null;
	previous: { receives: Receives; target: string | null } | null;
}

export interface KeyRow {
	id: number;
	name: string;
	created_at: string;
	last_used_at: string | null;
}

export interface Translation {
	html?: string;
	text?: string;
	cut: boolean;
}

/** The outside AI that translates; the key itself is never answered. */
export interface AiRow {
	url: string;
	model: string;
	key_end: string;
}

export interface Api {
	me(): Promise<Me>;
	login(email: string, password: string): Promise<Me>;
	logout(): Promise<void>;
	/** Own name and login email; another email needs the password. */
	saveMe(me: { name: string; email: string; password: string }): Promise<Me>;
	pushKey(): Promise<{ key: string }>;
	subscribe(browser: PushSubscriptionJSON & { dash: number | null; category: string | null }): Promise<void>;
	unsubscribe(): Promise<void>;
	testPush(notice: { title: string; body: string }): Promise<void>;
	changePassword(current: string, password: string): Promise<void>;
	domains(): Promise<DomainCount[]>;
	folders(dash: boolean, domain: string): Promise<Folders>;
	importDash(cursor: string | null): Promise<{ queued: number; cursor: string | null }>;
	addLabel(name: string, color: string): Promise<Label>;
	saveLabel(label: Label): Promise<void>;
	deleteLabel(id: number): Promise<void>;
	/** On the whole conversations of these mails. */
	label(ids: number[], add: number[], remove: number[]): Promise<void>;
	addKind(name: string): Promise<Kind>;
	renameKind(key: string, name: string): Promise<void>;
	deleteKind(key: string): Promise<void>;
	/** Also remembered for their senders. "" = no category. */
	categorise(ids: number[], category: string): Promise<{ count: number }>;
	/** Mail of the category in the inbox. */
	countKind(what: { category: string; dash: boolean; domain: string }): Promise<{ count: number }>;
	/** Moves some of it and answers which; until there are none. */
	clearKind(what: { category: string; dash: boolean; domain: string; to: "trash" | "archive" }): Promise<{ ids: number[] }>;
	rules(): Promise<RuleRow[]>;
	saveRule(id: number | null, rule: RuleInput): Promise<{ id: number } | undefined>;
	deleteRule(id: number): Promise<void>;
	runRule(id: number, part?: "sort" | "move"): Promise<{ count: number }>;
	previewRule(rule: Partial<RuleInput>): Promise<RulePreview>;
	/** What fits in the inbox goes to the trash, once. */
	trashFitting(rule: Partial<RuleInput>): Promise<{ ids: number[] }>;
	/** Everybody who has written, or been written to; the most frequent first. */
	ruleAddresses(side: "from" | "to"): Promise<{ address: string; count: number }[]>;
	learned(): Promise<SenderRow[]>;
	saveLearned(sender: SenderRow): Promise<void>;
	deleteLearned(sender: SenderRow): Promise<void>;
	emails(filter: { dash: string; folder: string; label: string; domain: string; category: string; filter: string; q: string; cursor: string }): Promise<EmailPage>;
	email(id: number): Promise<Email>;
	thread(id: number): Promise<Thread>;
	/** html: the mail as it was, with other words. cut: only the beginning of a very long mail. */
	translate(id: number, to: "vi" | "en"): Promise<Translation>;
	update(change: Change): Promise<{ ids: number[] }>;
	deleteForever(what: { ids: number[] } | { all: true; dash: boolean; domain: string }): Promise<{ deleted: number }>;
	drafts(): Promise<DraftRow[]>;
	draft(id: string): Promise<Draft>;
	newDraft(input: { mode: Mode; original_id?: number; domain?: string }): Promise<Draft>;
	saveDraft(id: string, text: DraftText): Promise<void>;
	deleteDraft(id: string): Promise<void>;
	attach(id: string, file: File): Promise<DraftFile>;
	detach(id: string, file: string): Promise<void>;
	sendDraft(id: string): Promise<{ id: number }>;
	senders(): Promise<Sender[]>;
	attachmentUrl(id: number, index: number): string;
	rawUrl(id: number): string;
	users(): Promise<UserRow[]>;
	/** A new user (id null) gets a temporary password, answered once. */
	saveUser(id: number | null, user: UserInput): Promise<{ password: string } | undefined>;
	resetPassword(id: number): Promise<{ password: string }>;
	deleteUser(id: number): Promise<void>;
	allDomains(): Promise<DomainRow[]>;
	syncDomains(): Promise<void>;
	checkDomains(domains: string[]): Promise<DomainRow[]>;
	route(domain: string, to: "mailhive" | "dash" | "previous", forwardTo?: string): Promise<DomainRow>;
	setForward(domain: string, forwardTo: string): Promise<DomainRow>;
	setSender(domain: string, sender: { name: string; local: string; signature: string }): Promise<DomainRow>;
	enableSending(domain: string): Promise<{ domain: DomainRow; added: string[]; conflicts: string[] }>;
	keys(): Promise<KeyRow[]>;
	/** The key itself is answered once. */
	addKey(name: string): Promise<{ key: string }>;
	deleteKey(id: number): Promise<void>;
	/** null = Workers AI. */
	ai(): Promise<AiRow | null>;
	/** Kept only if it translates; said: its try. An empty key keeps the one stored. */
	saveAi(outside: { url: string; model: string; key: string }): Promise<AiRow & { said: string }>;
	deleteAi(): Promise<void>;
}

export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly detail = "",
	) {
		super(message);
	}
}
