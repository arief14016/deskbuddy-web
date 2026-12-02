CREATE TABLE IF NOT EXISTS device_expressions (
  device_id text PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  command_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  expression text NOT NULL CHECK (expression IN ('happy', 'curious', 'thinking', 'sleepy')),
  user_text text NOT NULL CHECK (char_length(user_text) BETWEEN 1 AND 1000),
  reply_text text CHECK (reply_text IS NULL OR char_length(reply_text) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz
);
