-- Forwarding per recipient domain. No row, or NULL = not forwarded.
CREATE TABLE domains (
	domain TEXT PRIMARY KEY,
	forward_to TEXT
);

CREATE TABLE emails (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	raw_key TEXT NOT NULL UNIQUE,          -- R2 key of the .eml; a redelivered queue message is stored once
	domain TEXT NOT NULL,                  -- recipient domain: what access rights are checked on
	to_address TEXT NOT NULL,              -- envelope recipient
	from_address TEXT,
	from_name TEXT,
	subject TEXT,
	message_id TEXT,
	in_reply_to TEXT,
	references_header TEXT,
	text_body TEXT,
	html_body TEXT,
	attachments TEXT NOT NULL DEFAULT '[]', -- JSON [{key, name, type, size, contentId}]
	size INTEGER NOT NULL,
	failed INTEGER NOT NULL DEFAULT 0,     -- 1 = could not be read: envelope only, the whole mail is in the .eml
	received_at TEXT NOT NULL              -- ISO 8601, UTC
);

CREATE INDEX emails_received ON emails (received_at);
CREATE INDEX emails_domain_received ON emails (domain, received_at);
