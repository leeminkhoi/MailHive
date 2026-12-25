-- What the sender calls the people in To and Cc: JSON {address: name}. NULL = not read yet (src/inbound.ts).
ALTER TABLE emails ADD COLUMN recipient_names TEXT;
