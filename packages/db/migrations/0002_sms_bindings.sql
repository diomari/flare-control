ALTER TABLE messaging_accounts ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}';

CREATE TABLE inbound_bindings (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  external_channel_id TEXT NOT NULL,
  external_thread_id TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  deleted_at TEXT
);
CREATE UNIQUE INDEX inbound_bindings_lookup_idx
  ON inbound_bindings(platform, external_channel_id, external_thread_id);
CREATE INDEX inbound_bindings_workspace_idx
  ON inbound_bindings(workspace_id, platform, enabled);

INSERT INTO inbound_bindings (
  id,
  workspace_id,
  account_id,
  channel_id,
  agent_id,
  platform,
  external_channel_id,
  external_thread_id,
  enabled,
  permissions_json,
  created_at,
  updated_at,
  archived_at,
  deleted_at
)
SELECT
  id,
  workspace_id,
  account_id,
  channel_id,
  agent_id,
  'telegram',
  chat_id,
  COALESCE(thread_id, ''),
  enabled,
  permissions_json,
  created_at,
  updated_at,
  archived_at,
  deleted_at
FROM telegram_bindings;
