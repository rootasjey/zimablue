CREATE TABLE IF NOT EXISTS image_variant_backfill_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  snapshot_at INTEGER NOT NULL,
  max_image_id INTEGER NOT NULL DEFAULT 0,
  total_images INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'snapshotting',
  lock_token TEXT,
  locked_until INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS image_variant_backfill_items (
  job_id TEXT NOT NULL,
  image_id INTEGER NOT NULL,
  expected_variants TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (job_id, image_id),
  FOREIGN KEY (job_id) REFERENCES image_variant_backfill_jobs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_image_variant_backfill_job_status
  ON image_variant_backfill_items(job_id, status, image_id);
