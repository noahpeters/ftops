CREATE TABLE rejected_inquiries (
  integration_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  rejected_at INTEGER NOT NULL,
  evidence TEXT NOT NULL,
  alert_state TEXT NOT NULL DEFAULT 'pending' CHECK(alert_state IN ('pending','sent','review')),
  alert_due INTEGER NOT NULL DEFAULT 0,
  alert_started INTEGER,
  meta_event TEXT,
  meta_state TEXT NOT NULL CHECK(meta_state IN ('skipped','pending','sending','sent','review')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  PRIMARY KEY(integration_id,submission_id)
);
CREATE INDEX rejected_inquiries_due ON rejected_inquiries(integration_id,meta_state,next_attempt);
CREATE INDEX rejected_inquiries_history ON rejected_inquiries(workspace_id,rejected_at);
CREATE INDEX rejected_inquiries_alert_due ON rejected_inquiries(integration_id,alert_state,alert_due);
