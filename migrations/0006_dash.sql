-- 1 = mail of the second section ("the Dash"): a copy of our own, shown in a section of its own. A conversation is all of one kind.
ALTER TABLE emails ADD COLUMN dash INTEGER NOT NULL DEFAULT 0;

DROP INDEX emails_folder;
DROP INDEX emails_counts;
DROP INDEX emails_category;
CREATE INDEX emails_folder ON emails (dash, folder, received_at);
CREATE INDEX emails_counts ON emails (dash, domain, folder, read);
CREATE INDEX emails_category ON emails (dash, folder, read, category, domain);
