-- CapNord GPS : blocage anonyme d'un signaleur (empreintes hachées seulement).
CREATE TABLE IF NOT EXISTS community_report_blocks (
  blocker_hash TEXT NOT NULL,
  blocked_creator_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_hash, blocked_creator_hash)
);
-- Le Worker crée aussi cette table au premier appel (ensureSchema).
-- Les blocages sont nettoyés après 365 jours par la tâche quotidienne.
-- Empreinte d'appareil stable du créateur (sans IP), pour que le blocage
-- survive à un changement d'IP. ensureSchema ajoute la colonne si absente.
-- ALTER TABLE community_reports ADD COLUMN creator_device_hash TEXT;
