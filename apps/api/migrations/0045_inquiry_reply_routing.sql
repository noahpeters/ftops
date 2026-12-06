-- Opaque reply addresses bind to the original sending actor, never a client supplied recipient.
CREATE TABLE inquiry_reply_routes (
 token TEXT PRIMARY KEY,
 submission_id TEXT NOT NULL UNIQUE REFERENCES website_submissions(id),
 workspace_id TEXT NOT NULL,
 customer_id TEXT NOT NULL,
 recipient TEXT NOT NULL,
 address TEXT NOT NULL UNIQUE,
 created_at TEXT NOT NULL
);
CREATE TABLE inquiry_reply_receipts (
 id TEXT PRIMARY KEY,
 route_token TEXT NOT NULL REFERENCES inquiry_reply_routes(token),
 fingerprint TEXT NOT NULL,
 raw_key TEXT NOT NULL,
 envelope_from TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending',
 attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt INTEGER NOT NULL DEFAULT 0,
 first_send INTEGER,
 provider_id TEXT,
 last_error TEXT,
 created_at TEXT NOT NULL,
 UNIQUE(route_token,fingerprint)
);
CREATE INDEX inquiry_reply_receipts_due ON inquiry_reply_receipts(state,next_attempt);
