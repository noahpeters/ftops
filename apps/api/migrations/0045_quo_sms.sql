-- Explicit one-number mapping per workspace user. Deleting a user revokes sending.
CREATE TABLE quo_sms_mappings (
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  integration_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  quo_user_id TEXT NOT NULL,
  phone_number_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES users(workspace_id,user_id) ON DELETE CASCADE
);
CREATE TABLE sms_consent (
  workspace_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('consented','opted_out')),
  evidence TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id,phone)
);
CREATE TABLE quo_sms_messages (
  integration_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  customer_id TEXT,
  activity_id TEXT,
  direction TEXT NOT NULL,
  sender TEXT,
  recipients_json TEXT NOT NULL,
  quo_user_id TEXT,
  phone_number_id TEXT,
  conversation_id TEXT,
  status TEXT,
  text TEXT,
  media_json TEXT NOT NULL DEFAULT '[]',
  message_created_at TEXT NOT NULL,
  message_updated_at TEXT NOT NULL,
  last_status_checked_at TEXT,
  PRIMARY KEY(integration_id,message_id)
);
CREATE TABLE quo_sms_sends (
  workspace_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  content TEXT NOT NULL,
  state TEXT NOT NULL,
  message_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id,request_id)
);
-- Provider IDs are only unique inside an integration; retain existing ingestion history.
CREATE TABLE quo_message_ingestions_scoped (
  message_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  integration_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  external_phone TEXT,
  outcome TEXT NOT NULL CHECK(outcome IN ('noted','lead_created','ignored')),
  reason TEXT NOT NULL,
  customer_id TEXT REFERENCES customers(id),
  contact_id TEXT REFERENCES contacts(id),
  activity_id TEXT REFERENCES customer_activities(id),
  message_created_at TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(integration_id,message_id)
);
INSERT INTO quo_message_ingestions_scoped SELECT * FROM quo_message_ingestions;
DROP TABLE quo_message_ingestions;
ALTER TABLE quo_message_ingestions_scoped RENAME TO quo_message_ingestions;
CREATE INDEX quo_message_ingestions_workspace_idx ON quo_message_ingestions(workspace_id,message_created_at DESC);
CREATE INDEX quo_message_ingestions_conversation_idx ON quo_message_ingestions(conversation_id,message_created_at);
