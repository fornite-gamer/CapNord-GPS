-- CapNord GPS — partage de position en direct temporaire et prix de
-- carburant/recharge communautaires (Worker version 6).
-- Le Worker crée aussi ces tables au premier appel (ensureSchema) et migre
-- en douceur la contrainte anti-spam des anciennes bases ; cette migration
-- sert aux déploiements Wrangler classiques et à la documentation.
-- Aucune table existante n'est supprimée ni vidée.

-- Session de partage consenti : une seule ligne, chaque mise à jour écrase
-- la position précédente (aucun historique). lat/lon NULLables pour effacer
-- la position à l'arrêt ou à l'expiration. Seul le hachage salé du jeton
-- propriétaire est conservé. id = lien secret aléatoire, code = code court.
CREATE TABLE IF NOT EXISTS live_share_sessions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 40),
  lat REAL CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
  lon REAL CHECK (lon IS NULL OR lon BETWEEN -180 AND 180),
  accuracy REAL CHECK (accuracy IS NULL OR accuracy BETWEEN 0 AND 10000),
  heading REAL CHECK (heading IS NULL OR heading BETWEEN 0 AND 360),
  speed REAL CHECK (speed IS NULL OR speed BETWEEN 0 AND 150),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','stopped','expired')),
  owner_token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  stopped_at INTEGER
);
CREATE INDEX IF NOT EXISTS live_share_expiry_idx
  ON live_share_sessions (status, expires_at);

-- Prix communautaires : expiration 7 jours, masquage après 3 abus distincts.
CREATE TABLE IF NOT EXISTS fuel_prices (
  id TEXT PRIMARY KEY,
  place_key TEXT NOT NULL CHECK (length(place_key) BETWEEN 1 AND 80),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 80),
  lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
  fuel_type TEXT NOT NULL CHECK (fuel_type IN ('regular','premium','diesel','electric')),
  price REAL NOT NULL CHECK (price > 0 AND price <= 100000),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  unit TEXT NOT NULL CHECK (unit IN ('l','gal','kWh')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','hidden')),
  creator_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fuel_prices_geo_idx
  ON fuel_prices (status, expires_at, lat, lon);
CREATE INDEX IF NOT EXISTS fuel_prices_place_idx
  ON fuel_prices (place_key, fuel_type, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS fuel_price_confirmations (
  price_id TEXT NOT NULL REFERENCES fuel_prices(id) ON DELETE CASCADE,
  actor_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (price_id, actor_hash)
);
CREATE TABLE IF NOT EXISTS fuel_price_abuse (
  price_id TEXT NOT NULL REFERENCES fuel_prices(id) ON DELETE CASCADE,
  actor_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (price_id, actor_hash)
);

-- Anti-spam : nouvelles actions live_* et fuel_*. Recréer seulement cette
-- table technique en préservant les événements existants (migration douce,
-- identique à celle d'ensureSchema dans le Worker).
CREATE TABLE IF NOT EXISTS community_report_rate_events_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_hash TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create','vote','abuse','delete','block','live_create','live_update','live_stop','live_read','fuel_create','fuel_confirm','fuel_abuse')),
  created_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO community_report_rate_events_new (id, actor_hash, action, created_at)
  SELECT id, actor_hash, action, created_at FROM community_report_rate_events;
DROP TABLE community_report_rate_events;
ALTER TABLE community_report_rate_events_new RENAME TO community_report_rate_events;
CREATE INDEX IF NOT EXISTS community_report_rate_idx
  ON community_report_rate_events (actor_hash, action, created_at DESC);
