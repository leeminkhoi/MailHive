-- What mail is sorted into: can be renamed, removed and added to, each section (dash) its own. emails.category = key.
CREATE TABLE categories (
	key TEXT NOT NULL,                     -- person | order | finance | notice | promo: src/classify.ts sorts into these; others are added by hand
	name TEXT NOT NULL COLLATE NOCASE,
	dash INTEGER NOT NULL,
	hidden INTEGER NOT NULL DEFAULT 0,     -- one of the five was removed: adding its name again brings it back
	PRIMARY KEY (dash, key),
	UNIQUE (dash, name)
);
INSERT INTO categories (key, name, dash) VALUES
	('person', 'Khách hàng', 0), ('order', 'Đơn hàng', 0), ('finance', 'Thanh toán', 0), ('notice', 'Thông báo', 0), ('promo', 'Quảng cáo', 0),
	('person', 'Khách hàng', 1), ('order', 'Đơn hàng', 1), ('finance', 'Thanh toán', 1), ('notice', 'Thông báo', 1), ('promo', 'Quảng cáo', 1);
-- sender_categories.category '' = mail of this sender belongs to no category.
