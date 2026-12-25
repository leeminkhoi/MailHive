-- Folders, labels, rules and learned senders belong to one section (dash: 0 = ours, 1 = the Dash); what exists is ours.
-- Rebuilt, because a name or sender may now stand once in each. The copies of tables that name labels are made before the
-- old ones go: dropping labels first would take thread_labels with it (ON DELETE CASCADE).
CREATE TABLE folders_new (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL COLLATE NOCASE,
	dash INTEGER NOT NULL DEFAULT 0,
	UNIQUE (dash, name)
);
INSERT INTO folders_new (id, name) SELECT id, name FROM folders;
DROP TABLE folders;
ALTER TABLE folders_new RENAME TO folders;

CREATE TABLE labels_new (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL COLLATE NOCASE,
	color TEXT NOT NULL,                   -- #rrggbb
	dash INTEGER NOT NULL DEFAULT 0,
	UNIQUE (dash, name)
);
INSERT INTO labels_new (id, name, color) SELECT id, name, color FROM labels;
CREATE TABLE thread_labels_new (
	thread_id TEXT NOT NULL,
	label_id INTEGER NOT NULL REFERENCES labels_new (id) ON DELETE CASCADE,
	PRIMARY KEY (thread_id, label_id)
) WITHOUT ROWID;
INSERT INTO thread_labels_new SELECT thread_id, label_id FROM thread_labels;
CREATE TABLE rules_new (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	from_text TEXT NOT NULL DEFAULT '',
	to_text TEXT NOT NULL DEFAULT '',
	subject_text TEXT NOT NULL DEFAULT '',
	words TEXT NOT NULL DEFAULT '',
	folder TEXT,                           -- like emails.folder
	label_id INTEGER REFERENCES labels_new (id) ON DELETE SET NULL,
	category TEXT,
	star INTEGER NOT NULL DEFAULT 0,
	mark_read INTEGER NOT NULL DEFAULT 0,
	enabled INTEGER NOT NULL DEFAULT 1,
	dash INTEGER NOT NULL DEFAULT 0
);
INSERT INTO rules_new (id, from_text, to_text, subject_text, words, folder, label_id, category, star, mark_read, enabled)
	SELECT id, from_text, to_text, subject_text, words, folder, label_id, category, star, mark_read, enabled FROM rules;
DROP TABLE thread_labels;
DROP TABLE rules;
DROP TABLE labels;
ALTER TABLE labels_new RENAME TO labels;
ALTER TABLE thread_labels_new RENAME TO thread_labels;
ALTER TABLE rules_new RENAME TO rules;
CREATE INDEX thread_labels_label ON thread_labels (label_id);

CREATE TABLE sender_categories_new (
	from_address TEXT NOT NULL,
	domain TEXT NOT NULL,                  -- '' = every domain (set by who reads them all)
	dash INTEGER NOT NULL DEFAULT 0,
	category TEXT NOT NULL,
	PRIMARY KEY (from_address, domain, dash)
);
INSERT INTO sender_categories_new (from_address, domain, category) SELECT from_address, domain, category FROM sender_categories;
DROP TABLE sender_categories;
ALTER TABLE sender_categories_new RENAME TO sender_categories;
