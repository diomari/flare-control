CREATE TABLE knowledge_sources (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'cloudflare-ai-search',
  type TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  visibility TEXT NOT NULL DEFAULT 'agent_shared',
  source_url TEXT,
  file_name TEXT,
  mime_type TEXT,
  file_r2_key TEXT,
  ai_search_instance_id TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  sync_status TEXT NOT NULL DEFAULT 'pending',
  last_synced_at TEXT,
  last_indexed_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  deleted_at TEXT
);
CREATE INDEX knowledge_sources_workspace_idx ON knowledge_sources(workspace_id, status, updated_at);
CREATE UNIQUE INDEX knowledge_sources_workspace_instance_idx ON knowledge_sources(workspace_id, ai_search_instance_id);

CREATE TABLE knowledge_bindings (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  user_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'agent_shared',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  deleted_at TEXT
);
CREATE INDEX knowledge_bindings_agent_idx ON knowledge_bindings(workspace_id, agent_id, enabled, visibility);
CREATE INDEX knowledge_bindings_user_idx ON knowledge_bindings(workspace_id, user_id, enabled);

CREATE TABLE knowledge_documents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  remote_item_id TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  chunk_count INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  deleted_at TEXT
);
CREATE UNIQUE INDEX knowledge_documents_remote_idx ON knowledge_documents(source_id, remote_item_id);
CREATE INDEX knowledge_documents_source_idx ON knowledge_documents(workspace_id, source_id, status, updated_at);
