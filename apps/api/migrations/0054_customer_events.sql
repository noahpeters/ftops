-- Passive history extension. Existing activities keep their IDs, bodies and files.
CREATE TABLE customer_events (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 integration_id TEXT NOT NULL REFERENCES integrations(id), producer TEXT NOT NULL,
 external_id TEXT, external_key TEXT NOT NULL, content_hash TEXT NOT NULL,
 type TEXT NOT NULL, category TEXT, schema_version INTEGER NOT NULL,
 occurred_at TEXT NOT NULL, ingested_at TEXT NOT NULL, processed_at TEXT,
 title TEXT NOT NULL, summary TEXT, actor_name TEXT, label TEXT, icon TEXT,
 body_json TEXT, attachment_count INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL CHECK(state IN ('accepted','pending','processed','unresolved','retryable','failed','redacted','deleted')),
 attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL, last_error TEXT,
 duplicates INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0,
 UNIQUE(workspace_id,integration_id,producer,external_key),
 UNIQUE(workspace_id,id)
);
CREATE INDEX event_processing ON customer_events(state,due);
CREATE INDEX event_source ON customer_events(workspace_id,integration_id,ingested_at DESC,id DESC);
CREATE INDEX event_producer ON customer_events(workspace_id,producer,occurred_at DESC);
CREATE INDEX event_types ON customer_events(workspace_id,type,occurred_at DESC);
CREATE INDEX event_categories ON customer_events(workspace_id,category,occurred_at DESC);

CREATE TABLE event_customers (
 workspace_id TEXT NOT NULL, event_id TEXT NOT NULL, customer_id TEXT NOT NULL REFERENCES customers(id),
 occurred_at TEXT NOT NULL, PRIMARY KEY(workspace_id,event_id,customer_id),
 FOREIGN KEY(workspace_id,event_id) REFERENCES customer_events(workspace_id,id)
);
CREATE INDEX event_timeline ON event_customers(workspace_id,customer_id,occurred_at DESC,event_id DESC);
CREATE TABLE event_refs (
 workspace_id TEXT NOT NULL,event_id TEXT NOT NULL,kind TEXT NOT NULL,target_id TEXT NOT NULL,relationship TEXT NOT NULL,
 PRIMARY KEY(workspace_id,event_id,kind,target_id,relationship),
 FOREIGN KEY(workspace_id,event_id) REFERENCES customer_events(workspace_id,id)
);
CREATE INDEX event_related ON event_refs(workspace_id,kind,target_id,relationship,event_id);
CREATE TABLE event_customer_aliases (
 workspace_id TEXT NOT NULL,old_id TEXT NOT NULL,customer_id TEXT NOT NULL REFERENCES customers(id),
 PRIMARY KEY(workspace_id,old_id)
);
CREATE TABLE event_audit (
 id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,event_id TEXT NOT NULL,
 actor TEXT NOT NULL,action TEXT NOT NULL,created_at TEXT NOT NULL,before_ids TEXT,after_ids TEXT
);
CREATE INDEX event_audit_history ON event_audit(workspace_id,event_id,created_at);
CREATE TABLE event_failures (
 id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,integration_id TEXT NOT NULL,
 kind TEXT NOT NULL,code TEXT NOT NULL,created_at TEXT NOT NULL
);
CREATE INDEX event_recent_errors ON event_failures(workspace_id,integration_id,created_at DESC);
CREATE INDEX event_error_expiry ON event_failures(created_at);
CREATE INDEX quo_calls_contact_activity ON quo_call_ingestions(workspace_id,customer_id,contact_id,activity_id);
CREATE INDEX quo_messages_contact_activity ON quo_message_ingestions(workspace_id,customer_id,contact_id,activity_id);
CREATE INDEX customer_activities_history ON customer_activities(workspace_id,customer_id,occurred_at DESC,id DESC);
