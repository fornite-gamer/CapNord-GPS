-- CapNord GPS — jetons secrets de retrait par le créateur.
-- Seul le hachage salé du jeton est conservé dans D1.
CREATE TABLE IF NOT EXISTS community_report_owners (
  report_id TEXT PRIMARY KEY REFERENCES community_reports(id) ON DELETE CASCADE,
  owner_token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
