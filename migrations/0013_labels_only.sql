-- With role 'all': reads only the conversations with the labels of user_labels, of every domain; without labels nothing.
-- A column of its own, as a last label that is deleted must not open all mail. The code calls the two together the role 'labels'.
ALTER TABLE users ADD COLUMN labels_only INTEGER NOT NULL DEFAULT 0;
