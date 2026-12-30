-- Cloudflare D1 schema (single multi-event DB — reuse across future shows!)
CREATE TABLE IF NOT EXISTS vote_tally (
  event_slug TEXT NOT NULL,
  contestant_id TEXT NOT NULL,
  votes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_slug, contestant_id)
);

CREATE TABLE IF NOT EXISTS votes_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_slug TEXT NOT NULL,
  contestant_id TEXT NOT NULL,
  voter_token TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  ua_hash TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS votes_log_event_created_idx ON votes_log (event_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS votes_log_ip_idx ON votes_log (ip_hash, created_at DESC);

-- Seed Lock Upp 2 events
INSERT OR IGNORE INTO vote_tally (event_slug, contestant_id, votes) VALUES
  ('lockupp-s2', 'faisu', 0), ('lockupp-s2', 'uorfi', 0), ('lockupp-s2', 'rajat', 0), ('lockupp-s2', 'abhishek', 0),
  ('lockupp-s2', 'siwet', 0), ('lockupp-s2', 'avinash', 0), ('lockupp-s2', 'rakhi', 0), ('lockupp-s2', 'kashish', 0),
  ('lockupp-s2-evict', 'faisu', 0), ('lockupp-s2-evict', 'uorfi', 0), ('lockupp-s2-evict', 'rajat', 0), ('lockupp-s2-evict', 'abhishek', 0),
  ('lockupp-s2-evict', 'siwet', 0), ('lockupp-s2-evict', 'avinash', 0), ('lockupp-s2-evict', 'rakhi', 0), ('lockupp-s2-evict', 'kashish', 0),
  ('lockupp-s2-battle', 'faisu', 0), ('lockupp-s2-battle', 'uorfi', 0), ('lockupp-s2-battle', 'rajat', 0), ('lockupp-s2-battle', 'abhishek', 0),
  ('lockupp-s2-battle', 'siwet', 0), ('lockupp-s2-battle', 'avinash', 0), ('lockupp-s2-battle', 'rakhi', 0), ('lockupp-s2-battle', 'kashish', 0);
