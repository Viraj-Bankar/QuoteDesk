-- QuoteDesk v3.1 — Additive Migration: Catalogue Seed Tracking & Cursor Sync Index
-- Safe to run multiple times (idempotent). Never modifies or deletes existing records.

CREATE TABLE IF NOT EXISTS catalogue_seeds (
  company TEXT NOT NULL,
  seed_version TEXT NOT NULL,
  total_items INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (company, seed_version)
);

CREATE TABLE IF NOT EXISTS catalogue_seed_items (
  company TEXT NOT NULL,
  seed_id TEXT NOT NULL,
  seed_version TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (company, seed_id)
);

CREATE INDEX IF NOT EXISTS records_company_kind_updated_id
  ON records(company, kind, updated_at, id);

ALTER TABLE catalogue_seeds ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalogue_seed_items ENABLE ROW LEVEL SECURITY;

INSERT INTO schema_migrations (version) VALUES (310) ON CONFLICT (version) DO NOTHING;
