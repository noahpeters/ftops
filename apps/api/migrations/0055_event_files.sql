-- A file is claimed by one immutable event. Multiple customer associations
-- share that event and never require copying the R2 object.
CREATE TABLE event_files (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  integration_id TEXT NOT NULL,
  event_id TEXT REFERENCES customer_events(id),
  state TEXT NOT NULL CHECK(state IN ('staged','ready','attached','deleting')),
  expires_at INTEGER NOT NULL,
  original_filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 104857600),
  sha256 TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  CHECK ((state='attached' AND event_id IS NOT NULL) OR state='deleting'
    OR (state IN ('staged','ready') AND event_id IS NULL))
);
CREATE INDEX event_files_cleanup ON event_files(state,expires_at);
CREATE INDEX event_files_event ON event_files(workspace_id,event_id);
