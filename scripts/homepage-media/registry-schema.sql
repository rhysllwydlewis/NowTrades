-- Explicit pilot schema only. Not imported by startup, migrations or admin routes.
CREATE TABLE nt_media_quota (
  owner_id text PRIMARY KEY CHECK (length(trim(owner_id)) BETWEEN 1 AND 128),
  capacity_bytes bigint NOT NULL CHECK (capacity_bytes >= 0),
  allocated_bytes bigint NOT NULL DEFAULT 0 CHECK (allocated_bytes BETWEEN 0 AND capacity_bytes)
);
CREATE TABLE nt_media_asset (
  asset_id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES nt_media_quota(owner_id),
  request_id uuid NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/gif','image/webp','video/mp4','video/webm','video/quicktime')),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','ready')),
  object_revision text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ready_at timestamptz,
  UNIQUE (owner_id, request_id),
  CHECK (
    (state='reserved' AND object_revision IS NULL AND ready_at IS NULL)
    OR (state='ready' AND object_revision IS NOT NULL AND length(object_revision) BETWEEN 1 AND 512 AND ready_at IS NOT NULL)
  )
);

-- Byte identity, ownership and retry keys never change, even if another writer
-- accidentally attempts an in-place update. Readiness is a one-way transition.
CREATE FUNCTION nt_guard_media_asset_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'reserved' OR NEW.state <> 'ready' OR
     (NEW.asset_id,NEW.owner_id,NEW.request_id,NEW.size_bytes,NEW.mime_type,NEW.digest,NEW.created_at)
     IS DISTINCT FROM
     (OLD.asset_id,OLD.owner_id,OLD.request_id,OLD.size_bytes,OLD.mime_type,OLD.digest,OLD.created_at)
  THEN
    RAISE EXCEPTION 'Immutable media reservation cannot be rewritten' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER nt_media_asset_update BEFORE UPDATE ON nt_media_asset
  FOR EACH ROW EXECUTE FUNCTION nt_guard_media_asset_update();
