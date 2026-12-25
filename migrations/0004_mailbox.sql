-- Read, star and folder are shared by everyone who may read the domain: one mailbox, many readers.
ALTER TABLE emails ADD COLUMN folder TEXT NOT NULL DEFAULT 'inbox'; -- inbox | sent | archive | spam | trash | folders.id
ALTER TABLE emails ADD COLUMN outgoing INTEGER NOT NULL DEFAULT 0;  -- 1 = sent from here: from_address is ours
ALTER TABLE emails ADD COLUMN read INTEGER NOT NULL DEFAULT 0;
ALTER TABLE emails ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;
ALTER TABLE emails ADD COLUMN thread_id TEXT;                       -- raw_key of the first mail of the conversation; one domain only
ALTER TABLE emails ADD COLUMN to_list TEXT;                         -- header addresses, joined with ", "
ALTER TABLE emails ADD COLUMN cc_list TEXT;
ALTER TABLE emails ADD COLUMN bcc_list TEXT;                        -- outgoing only
ALTER TABLE emails ADD COLUMN reply_to TEXT;
ALTER TABLE emails ADD COLUMN sent_by INTEGER;                      -- users.id
-- Lower case without accents (src/text.ts searchable), so "don hang" finds "Đơn hàng".
ALTER TABLE emails ADD COLUMN subject_key TEXT;                     -- also without Re: / Fwd:
ALTER TABLE emails ADD COLUMN from_key TEXT;
ALTER TABLE emails ADD COLUMN search_text TEXT;

UPDATE emails SET thread_id = raw_key, subject_key = lower(coalesce(subject, '')),
	from_key = lower(coalesce(from_name, '') || ' ' || coalesce(from_address, '')),
	search_text = lower(coalesce(subject, '') || ' ' || coalesce(from_name, '') || ' ' || coalesce(from_address, '') || ' ' || to_address || ' ' || substr(coalesce(text_body, ''), 1, 100000));

CREATE INDEX emails_folder ON emails (folder, received_at);
CREATE INDEX emails_domain_folder ON emails (domain, folder, received_at);
CREATE INDEX emails_counts ON emails (domain, folder, read);
CREATE INDEX emails_thread ON emails (thread_id, folder, received_at);
CREATE INDEX emails_message ON emails (message_id);
CREATE INDEX emails_sent ON emails (domain, from_address, subject_key) WHERE outgoing = 1;

CREATE TABLE folders (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

-- Private to their author until sent.
CREATE TABLE drafts (
	id TEXT PRIMARY KEY,
	user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	mode TEXT NOT NULL,                       -- new | reply | reply_all | forward
	original_id INTEGER,                      -- emails.id answered or forwarded
	thread_id TEXT,                           -- of the original
	from_address TEXT NOT NULL,
	to_list TEXT NOT NULL DEFAULT '',
	cc_list TEXT NOT NULL DEFAULT '',
	bcc_list TEXT NOT NULL DEFAULT '',
	subject TEXT NOT NULL DEFAULT '',
	html TEXT NOT NULL DEFAULT '',
	text TEXT NOT NULL DEFAULT '',
	quote INTEGER NOT NULL DEFAULT 1,         -- 1 = the original is added below when sent
	attachments TEXT NOT NULL DEFAULT '[]',   -- like emails.attachments
	sending_at TEXT,                          -- set while it is being sent; left set = nobody knows whether it went out
	updated_at TEXT NOT NULL
);
CREATE INDEX drafts_user ON drafts (user_id, updated_at);

ALTER TABLE users ADD COLUMN can_send INTEGER NOT NULL DEFAULT 0;   -- admins always may

ALTER TABLE domains ADD COLUMN sender_name TEXT;
ALTER TABLE domains ADD COLUMN sender_local TEXT;                   -- the part before @ proposed for a new mail
ALTER TABLE domains ADD COLUMN signature TEXT;                      -- plain text
