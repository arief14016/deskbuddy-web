CREATE TABLE IF NOT EXISTS devices (
  id text PRIMARY KEY,
  name text NOT NULL,
  token_hash text NOT NULL,
  last_seen timestamptz,
  firmware_version text NOT NULL DEFAULT 'unknown',
  active_mode text NOT NULL DEFAULT 'normal',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT devices_firmware_version_length CHECK (char_length(firmware_version) BETWEEN 1 AND 64),
  CONSTRAINT devices_active_mode_allowed CHECK (active_mode IN ('normal', 'focus', 'quiet'))
);

CREATE INDEX IF NOT EXISTS devices_last_seen_idx ON devices (last_seen);
