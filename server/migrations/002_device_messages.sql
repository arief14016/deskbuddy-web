CREATE TABLE IF NOT EXISTS device_messages (
  device_id text PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  message_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  message_text varchar(100) NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  CONSTRAINT device_messages_text_nonempty CHECK (char_length(btrim(message_text)) BETWEEN 1 AND 100),
  CONSTRAINT device_messages_single_line CHECK (message_text !~ E'[\r\n]')
);
