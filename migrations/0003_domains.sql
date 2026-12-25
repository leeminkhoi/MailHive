-- What Cloudflare said about each zone last time (src/cloudflare.ts); NULL checked_at = never read.
ALTER TABLE domains ADD COLUMN zone_id TEXT;           -- NULL = no longer in the account
ALTER TABLE domains ADD COLUMN routing INTEGER;        -- Email Routing on / off
ALTER TABLE domains ADD COLUMN receives TEXT;          -- catch-all goes to: mailhive | dash | worker | forward | drop | off
ALTER TABLE domains ADD COLUMN target TEXT;            -- the address or other Worker it goes to
ALTER TABLE domains ADD COLUMN sending TEXT;           -- Email Sending: on | off | none
ALTER TABLE domains ADD COLUMN sending_error TEXT;
ALTER TABLE domains ADD COLUMN error TEXT;
ALTER TABLE domains ADD COLUMN checked_at TEXT;
ALTER TABLE domains ADD COLUMN previous_rule TEXT;     -- JSON: the catch-all before MailHive took it, to give it back
