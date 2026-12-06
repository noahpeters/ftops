-- Explicit send-as grants: provision only after the provider authorizes the address (#36).
CREATE TABLE email_staff_senders (
 workspace_id TEXT NOT NULL, email TEXT NOT NULL, from_address TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(workspace_id,email)
);
CREATE TABLE customer_email_conversations (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, customer_id TEXT NOT NULL,
 customer_email TEXT NOT NULL, mailbox TEXT NOT NULL, source_ingestion_id TEXT NOT NULL UNIQUE,
 enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, source_message_key TEXT NOT NULL,
 UNIQUE(workspace_id,customer_id,source_message_key)
);
CREATE TABLE customer_email_route_messages (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES customer_email_conversations(id),
 ingestion_id TEXT NOT NULL UNIQUE, message_key TEXT NOT NULL, direction TEXT NOT NULL,
 payload TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL,
 UNIQUE(conversation_id,message_key)
);
CREATE TABLE customer_email_deliveries (
 id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES customer_email_route_messages(id),
 recipient TEXT NOT NULL, payload TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending', first_attempt INTEGER, next_attempt INTEGER NOT NULL DEFAULT 0,
 attempts INTEGER NOT NULL DEFAULT 0, provider_id TEXT, last_error TEXT,
 UNIQUE(message_id,recipient)
);
CREATE INDEX customer_email_deliveries_due ON customer_email_deliveries(state,next_attempt);
ALTER TABLE customer_email_ingestions ADD COLUMN conversation_id TEXT;
