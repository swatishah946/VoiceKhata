-- Durable inbox: every accepted WhatsApp message is stored in Postgres before
-- it is queued. Redis only schedules the work; if a queued job is lost, the
-- sweeper re-queues it from this table. Additive only.
CREATE TABLE IF NOT EXISTS inbound_messages (
  message_sid VARCHAR(64) PRIMARY KEY,
  organization_id UUID NOT NULL,
  from_phone VARCHAR(20) NOT NULL,
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('text', 'audio', 'image', 'other')),
  body TEXT,
  media_url TEXT,
  media_type VARCHAR(100),
  status VARCHAR(12) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  received_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_inbound_unfinished
  ON inbound_messages (status, updated_at)
  WHERE status IN ('queued', 'processing');
