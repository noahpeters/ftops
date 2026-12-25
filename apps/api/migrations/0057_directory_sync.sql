-- No implied grants. Replacing a connection requires a new administrative decision.
CREATE TABLE application_directory_access (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  authorization_id TEXT NOT NULL REFERENCES application_authorizations(id),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  changed_at TEXT NOT NULL,
  changed_by TEXT NOT NULL
);
CREATE INDEX directory_decision ON application_directory_access(workspace_id,authorization_id,sequence DESC);

-- An installation's opaque local key is distinct from the canonical customer ID.
-- Store the result in the same transaction for lost acknowledgments. Retries
-- must receive the exact revision, even if it has since changed.
CREATE TABLE application_directory_writes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  external_workspace_id TEXT NOT NULL,
  authorization_id TEXT NOT NULL REFERENCES application_authorizations(id),
  operation_id TEXT NOT NULL,
  local_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('create','update')),
  fingerprint TEXT NOT NULL,
  written_at TEXT NOT NULL,
  result TEXT,
  UNIQUE(workspace_id,client_id,installation_id,external_workspace_id,operation_id)
);
CREATE INDEX directory_mapping ON application_directory_writes(workspace_id,client_id,installation_id,external_workspace_id,local_id);
CREATE UNIQUE INDEX directory_create ON application_directory_writes(workspace_id,client_id,installation_id,external_workspace_id,local_id) WHERE kind='create';

CREATE UNIQUE INDEX directory_created_customer ON application_directory_writes(workspace_id,client_id,installation_id,external_workspace_id,customer_id) WHERE kind='create';

ALTER TABLE customer_addresses ADD COLUMN archived_at TEXT;
CREATE INDEX directory_names ON customers(workspace_id,display_name COLLATE NOCASE,id);

-- A compact change feed, not activity history. One row per customer. Changing
-- any shared field moves the ID past every prior cursor within the D1 write.
-- Existing unchanged customers read as version 1 without a directory backfill.
CREATE TABLE directory_revisions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  UNIQUE(workspace_id,customer_id)
);
CREATE INDEX directory_changes ON directory_revisions(workspace_id,sequence);

CREATE TRIGGER directory_customers_insert AFTER INSERT ON customers
BEGIN
  INSERT INTO directory_revisions(workspace_id,customer_id)
  VALUES(NEW.workspace_id,NEW.id)
  ON CONFLICT(workspace_id,customer_id) DO UPDATE SET sequence=excluded.sequence;
END;
CREATE TRIGGER directory_customers_update AFTER UPDATE OF display_name,company_name,status,primary_contact_id ON customers
WHEN OLD.display_name IS NOT NEW.display_name OR OLD.company_name IS NOT NEW.company_name OR OLD.status IS NOT NEW.status OR OLD.primary_contact_id IS NOT NEW.primary_contact_id
BEGIN
  INSERT INTO directory_revisions(workspace_id,customer_id)
  VALUES(NEW.workspace_id,NEW.id)
  ON CONFLICT(workspace_id,customer_id) DO UPDATE SET sequence=excluded.sequence;
END;
CREATE TRIGGER directory_customers_delete AFTER DELETE ON customers
BEGIN
  INSERT INTO directory_revisions(workspace_id,customer_id)
  VALUES(OLD.workspace_id,OLD.id)
  ON CONFLICT(workspace_id,customer_id) DO UPDATE SET sequence=excluded.sequence;
END;

CREATE TRIGGER directory_contacts_insert AFTER INSERT ON contacts
BEGIN
  INSERT INTO directory_revisions(workspace_id,customer_id)
  VALUES(NEW.workspace_id,NEW.customer_id)
  ON CONFLICT(workspace_id,customer_id) DO UPDATE SET sequence=excluded.sequence;
END;
CREATE TRIGGER directory_contacts_update AFTER UPDATE OF display_name,email,phone,role,status,is_primary ON contacts
WHEN OLD.display_name IS NOT NEW.display_name OR OLD.email IS NOT NEW.email OR OLD.phone IS NOT NEW.phone OR OLD.role IS NOT NEW.role OR OLD.status IS NOT NEW.status OR OLD.is_primary IS NOT NEW.is_primary
BEGIN
  INSERT INTO directory_revisions(workspace_id,customer_id)
  VALUES(NEW.workspace_id,NEW.customer_id)
  ON CONFLICT(workspace_id,customer_id) DO UPDATE SET sequence=excluded.sequence;
END;
CREATE TRIGGER directory_contacts_delete AFTER DELETE ON contacts
BEGIN
  INSERT INTO directory_revisions(workspace_id,customer_id)
  VALUES(OLD.workspace_id,OLD.customer_id)
  ON CONFLICT(workspace_id,customer_id) DO UPDATE SET sequence=excluded.sequence;
END;

CREATE TRIGGER directory_customer_addresses_insert AFTER INSERT ON customer_addresses
BEGIN
  INSERT INTO directory_revisions(workspace_id,customer_id)
  VALUES(NEW.workspace_id,NEW.customer_id)
  ON CONFLICT(workspace_id,customer_id) DO UPDATE SET sequence=excluded.sequence;
END;
CREATE TRIGGER directory_customer_addresses_update AFTER UPDATE OF address_type,line1,line2,city,region,postal_code,country,is_primary,archived_at ON customer_addresses
WHEN OLD.address_type IS NOT NEW.address_type OR OLD.line1 IS NOT NEW.line1 OR OLD.line2 IS NOT NEW.line2 OR OLD.city IS NOT NEW.city OR OLD.region IS NOT NEW.region OR OLD.postal_code IS NOT NEW.postal_code OR OLD.country IS NOT NEW.country OR OLD.is_primary IS NOT NEW.is_primary OR OLD.archived_at IS NOT NEW.archived_at
BEGIN
  INSERT INTO directory_revisions(workspace_id,customer_id)
  VALUES(NEW.workspace_id,NEW.customer_id)
  ON CONFLICT(workspace_id,customer_id) DO UPDATE SET sequence=excluded.sequence;
END;
CREATE TRIGGER directory_customer_addresses_delete AFTER DELETE ON customer_addresses
BEGIN
  INSERT INTO directory_revisions(workspace_id,customer_id)
  VALUES(OLD.workspace_id,OLD.customer_id)
  ON CONFLICT(workspace_id,customer_id) DO UPDATE SET sequence=excluded.sequence;
END;
