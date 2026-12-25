-- What a user with role 'domains' may read besides the mail of user_domains: the conversations with these labels, of any domain.
CREATE TABLE user_labels (
	user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	label_id INTEGER NOT NULL REFERENCES labels (id) ON DELETE CASCADE,
	PRIMARY KEY (user_id, label_id)
) WITHOUT ROWID;
