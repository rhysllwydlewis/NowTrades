CREATE TABLE IF NOT EXISTS nowtrades_collections (
  name text PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 128),
  documents jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(documents) = 'array'),
  indexes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(indexes) = 'array'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
