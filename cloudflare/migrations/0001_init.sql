-- CapNord GPS — schéma D1 des signalements communautaires.
-- Le Worker crée aussi ces tables au premier appel; cette migration sert
-- aux déploiements Wrangler classiques et à la documentation.

CREATE TABLE IF NOT EXISTS capnord_meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );

CREATE TABLE IF NOT EXISTS community_reports (
     id TEXT PRIMARY KEY,
     report_type TEXT NOT NULL CHECK (report_type IN ('construction','police','accident','closure','traffic','hazard','stopped','weather')),
     lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
     lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
     description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 80),
     status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','gone','pending_review','removed')),
     creator_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   );

CREATE TABLE IF NOT EXISTS community_report_owners (
     report_id TEXT PRIMARY KEY REFERENCES community_reports(id) ON DELETE CASCADE,
     owner_token_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );

CREATE TABLE IF NOT EXISTS community_report_votes (
     report_id TEXT NOT NULL REFERENCES community_reports(id) ON DELETE CASCADE,
     actor_hash TEXT NOT NULL,
     vote TEXT NOT NULL CHECK (vote IN ('still','gone')),
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (report_id, actor_hash)
   );

CREATE TABLE IF NOT EXISTS community_report_abuse (
     report_id TEXT NOT NULL REFERENCES community_reports(id) ON DELETE CASCADE,
     actor_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (report_id, actor_hash)
   );

CREATE TABLE IF NOT EXISTS community_report_rate_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     actor_hash TEXT NOT NULL,
     action TEXT NOT NULL CHECK (action IN ('create','vote','abuse')),
     created_at INTEGER NOT NULL
   );

CREATE TABLE IF NOT EXISTS capnord_moderation_log (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     report_id TEXT,
     action TEXT NOT NULL,
     note TEXT NOT NULL DEFAULT '',
     created_at INTEGER NOT NULL
   );

CREATE INDEX IF NOT EXISTS community_reports_geo_idx
     ON community_reports (status, expires_at, lat, lon);

CREATE INDEX IF NOT EXISTS community_reports_type_idx
     ON community_reports (report_type, status, expires_at);

CREATE INDEX IF NOT EXISTS community_report_rate_idx
     ON community_report_rate_events (actor_hash, action, created_at DESC);
