-- Browsers that asked to be told about new mail (src/push.ts). They go with the session: after logging out nothing is sent.
CREATE TABLE push_subscriptions (
	endpoint TEXT PRIMARY KEY,
	token_hash TEXT NOT NULL REFERENCES sessions (token_hash) ON DELETE CASCADE,
	p256dh TEXT NOT NULL,
	auth TEXT NOT NULL,
	dash INTEGER,       -- only this section; NULL = both
	category TEXT       -- only this category; NULL = all
);
CREATE INDEX push_subscriptions_token ON push_subscriptions (token_hash);
-- What we sign with (VAPID), made at the first use. A new key would end every subscription.
CREATE TABLE push_key (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	public TEXT NOT NULL,
	private_jwk TEXT NOT NULL
);
