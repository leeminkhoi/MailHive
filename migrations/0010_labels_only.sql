-- Folders someone added become labels, as in Gmail: their mail gets the label and is archived, their rules do the same.
INSERT INTO labels (name, color, dash)
	SELECT name, CASE id % 8 WHEN 0 THEN '#1f63b5' WHEN 1 THEN '#0f7480' WHEN 2 THEN '#8a3f97' WHEN 3 THEN '#b3481e' WHEN 4 THEN '#2b7a4b' WHEN 5 THEN '#8a6410' WHEN 6 THEN '#b02a5b' ELSE '#5a55b8' END, dash
	FROM folders WHERE true
	ON CONFLICT (dash, name) DO NOTHING;
CREATE TABLE folder_labels AS
	SELECT CAST(folders.id AS TEXT) AS folder, labels.id AS label_id FROM folders JOIN labels ON labels.dash = folders.dash AND labels.name = folders.name;

INSERT OR IGNORE INTO thread_labels (thread_id, label_id)
	SELECT DISTINCT emails.thread_id, folder_labels.label_id FROM emails JOIN folder_labels ON folder_labels.folder = emails.folder WHERE emails.thread_id IS NOT NULL;
UPDATE emails SET folder = iif(outgoing = 1, 'sent', 'archive') WHERE folder IN (SELECT folder FROM folder_labels);

-- A rule has one label: where it already had another, a second rule gives the folder's.
INSERT INTO rules (from_text, to_text, subject_text, words, has_file, folder, label_id, enabled, dash)
	SELECT from_text, to_text, subject_text, words, has_file, 'archive', folder_labels.label_id, enabled, dash
	FROM rules JOIN folder_labels ON folder_labels.folder = rules.folder WHERE rules.label_id <> folder_labels.label_id ORDER BY rules.id;
UPDATE rules SET label_id = coalesce(label_id, (SELECT label_id FROM folder_labels WHERE folder_labels.folder = rules.folder)), folder = 'archive'
	WHERE folder IN (SELECT folder FROM folder_labels);

DROP TABLE folder_labels;
-- Only emptied: the Worker that runs until the next deploy still reads it. Nothing else uses it any more.
DELETE FROM folders;
