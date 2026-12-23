-- Existing receipt tables remain authoritative. This projection owns the original
-- customer record and a replayable file manifest, independent of extraction/delivery.
CREATE TABLE email_correspondence (
 activity_id TEXT PRIMARY KEY REFERENCES customer_activities(id),
 workspace_id TEXT NOT NULL, customer_id TEXT NOT NULL, contact_id TEXT,
 submission_id TEXT, conversation_id TEXT, ingestion_id TEXT UNIQUE,
 direction TEXT NOT NULL, sender TEXT NOT NULL, recipients TEXT NOT NULL,
 message_id TEXT, in_reply_to TEXT, refs TEXT, raw_key TEXT,
 recorded_at TEXT NOT NULL, files TEXT NOT NULL, file_state TEXT NOT NULL,
 file_attempts INTEGER NOT NULL DEFAULT 0, file_due INTEGER NOT NULL DEFAULT 0, file_error TEXT
);
CREATE INDEX correspondence_due ON email_correspondence(file_state,file_due);
CREATE INDEX correspondence_customer ON email_correspondence(workspace_id,customer_id);
ALTER TABLE customer_note_files ADD COLUMN content_id TEXT;
ALTER TABLE inquiry_reply_receipts ADD COLUMN parsed_at TEXT;
ALTER TABLE inquiry_reply_receipts ADD COLUMN authorized_at TEXT;
ALTER TABLE inquiry_reply_receipts ADD COLUMN reviewed_by TEXT;
ALTER TABLE inquiry_reply_receipts ADD COLUMN reviewed_at TEXT;
ALTER TABLE inquiry_reply_receipts ADD COLUMN notification TEXT;
ALTER TABLE inquiry_reply_receipts ADD COLUMN notification_state TEXT;
ALTER TABLE inquiry_reply_receipts ADD COLUMN notified_at TEXT;
ALTER TABLE inquiry_reply_receipts ADD COLUMN header_sender TEXT;
ALTER TABLE inquiry_reply_receipts ADD COLUMN subject TEXT;
ALTER TABLE inquiry_reply_receipts ADD COLUMN preview TEXT;
ALTER TABLE customer_email_ingestions ADD COLUMN processing_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customer_email_ingestions ADD COLUMN extraction_state TEXT;
ALTER TABLE customer_email_ingestions ADD COLUMN parsed_at TEXT;
ALTER TABLE customer_email_ingestions ADD COLUMN authorized_at TEXT;
ALTER TABLE inquiry_mail ADD COLUMN recording_due INTEGER;
ALTER TABLE inquiry_mail ADD COLUMN recording_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inquiry_mail ADD COLUMN recording_error TEXT;
CREATE INDEX inquiry_mail_recording ON inquiry_mail(recording_due);
ALTER TABLE customer_email_ingestions ADD COLUMN preview TEXT;
ALTER TABLE customer_email_ingestions ADD COLUMN routing_error TEXT;
