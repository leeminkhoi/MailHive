-- What a mail is about (src/classify.ts): person | order | finance | notice | promo. NULL = sent mail, or from before this.
ALTER TABLE emails ADD COLUMN category TEXT;
CREATE INDEX emails_category ON emails (folder, read, category, domain);

-- A person corrected the category of a sender: used for all later mail. domain '' = every domain (set by who reads them all).
CREATE TABLE sender_categories (
	from_address TEXT NOT NULL,
	domain TEXT NOT NULL,
	category TEXT NOT NULL,
	PRIMARY KEY (from_address, domain)
);

-- Shared by everyone, like folders. A label sits on the whole conversation.
CREATE TABLE labels (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL UNIQUE COLLATE NOCASE,
	color TEXT NOT NULL                    -- #rrggbb
);
CREATE TABLE thread_labels (
	thread_id TEXT NOT NULL,
	label_id INTEGER NOT NULL REFERENCES labels (id) ON DELETE CASCADE,
	PRIMARY KEY (thread_id, label_id)
) WITHOUT ROWID;
CREATE INDEX thread_labels_label ON thread_labels (label_id);

-- Run on every new mail, in this order; a later one wins. Conditions: all that are set must hold; commas = any of.
CREATE TABLE rules (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	from_text TEXT NOT NULL DEFAULT '',
	to_text TEXT NOT NULL DEFAULT '',
	subject_text TEXT NOT NULL DEFAULT '',
	words TEXT NOT NULL DEFAULT '',
	folder TEXT,                           -- like emails.folder
	label_id INTEGER REFERENCES labels (id) ON DELETE SET NULL,
	category TEXT,
	star INTEGER NOT NULL DEFAULT 0,
	mark_read INTEGER NOT NULL DEFAULT 0,
	enabled INTEGER NOT NULL DEFAULT 1
);
