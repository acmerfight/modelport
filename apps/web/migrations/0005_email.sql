ALTER TABLE members ADD COLUMN email TEXT COLLATE NOCASE;
ALTER TABLE members ADD COLUMN temporary_until INTEGER;
CREATE UNIQUE INDEX member_email ON members(email);
