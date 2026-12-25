CREATE TABLE users (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	email TEXT NOT NULL UNIQUE,                                     -- lower case, the login name
	name TEXT NOT NULL,
	role TEXT NOT NULL CHECK (role IN ('admin', 'all', 'domains')), -- all = reads every domain, domains = only user_domains
	password_hash TEXT NOT NULL,                                    -- src/password.ts
	must_change INTEGER NOT NULL DEFAULT 1,                         -- 1 = the password was made by an admin: only allowed to change it
	disabled INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL
);

CREATE TABLE user_domains (
	user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	domain TEXT NOT NULL,
	PRIMARY KEY (user_id, domain)
);

CREATE TABLE sessions (
	token_hash TEXT PRIMARY KEY, -- SHA-256 hex of the cookie
	user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	expires_at TEXT NOT NULL
);

CREATE INDEX sessions_user ON sessions (user_id);
