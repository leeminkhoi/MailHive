-- The outside AI that translates in place of Workers AI (src/ai.ts); no row = Workers AI.
CREATE TABLE ai (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	url TEXT NOT NULL,        -- up to /chat/completions
	model TEXT NOT NULL,
	key_sealed TEXT NOT NULL, -- AES-GCM, opened by what CLOUDFLARE_API_TOKEN gives
	key_end TEXT NOT NULL     -- its last 4 characters, to tell keys apart
);
