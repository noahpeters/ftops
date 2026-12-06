CREATE TABLE custos_staff_links (
  subject TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE
);

CREATE TRIGGER custos_staff_links_after_user_delete
AFTER DELETE ON users
WHEN NOT EXISTS (SELECT 1 FROM users WHERE email = OLD.email)
BEGIN
  DELETE FROM custos_staff_links WHERE email = OLD.email;
END;

CREATE TRIGGER custos_staff_links_after_user_email_update
AFTER UPDATE OF email ON users
WHEN OLD.email <> NEW.email AND NOT EXISTS (SELECT 1 FROM users WHERE email = OLD.email)
BEGIN
  DELETE FROM custos_staff_links WHERE email = OLD.email;
END;
