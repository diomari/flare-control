import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const timestamps = {
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  archivedAt: text("archived_at"),
  deletedAt: text("deleted_at")
};

const workspaceId = text("workspace_id").notNull();

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  name: text("name"),
  accessSubject: text("access_subject"),
  ...timestamps
}, table => ({
  emailIdx: uniqueIndex("users_email_idx").on(table.email)
}));

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  settingsJson: text("settings_json").notNull().default("{}"),
  ...timestamps
}, table => ({
  slugIdx: uniqueIndex("workspaces_slug_idx").on(table.slug)
}));

export const roles = sqliteTable("roles", {
  id: text("id").primaryKey(),
  workspaceId,
  name: text("name").notNull(),
  permissionsJson: text("permissions_json").notNull(),
  ...timestamps
}, table => ({
  workspaceNameIdx: uniqueIndex("roles_workspace_name_idx").on(table.workspaceId, table.name)
}));

export const workspaceMembers = sqliteTable("workspace_members", {
  id: text("id").primaryKey(),
  workspaceId,
  userId: text("user_id").notNull(),
  roleId: text("role_id").notNull(),
  status: text("status").notNull().default("active"),
  ...timestamps
}, table => ({
  userWorkspaceIdx: uniqueIndex("workspace_members_user_workspace_idx").on(table.userId, table.workspaceId),
  workspaceIdx: index("workspace_members_workspace_idx").on(table.workspaceId)
}));

export const agents = sqliteTable("agents", {
  id: text("id").primaryKey(),
  workspaceId,
  activeVersionId: text("active_version_id"),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  status: text("status").notNull().default("active"),
  ...timestamps
}, table => ({
  workspaceStatusIdx: index("agents_workspace_status_idx").on(table.workspaceId, table.status)
}));

export const agentVersions = sqliteTable("agent_versions", {
  id: text("id").primaryKey(),
  workspaceId,
  agentId: text("agent_id").notNull(),
  version: integer("version").notNull(),
  role: text("role").notNull().default(""),
  instructions: text("instructions").notNull().default(""),
  systemPrompt: text("system_prompt").notNull().default(""),
  modelProvider: text("model_provider").notNull(),
  modelName: text("model_name").notNull(),
  modelSettingsJson: text("model_settings_json").notNull().default("{}"),
  memorySettingsJson: text("memory_settings_json").notNull().default("{}"),
  permissionsJson: text("permissions_json").notNull().default("[]"),
  createdBy: text("created_by"),
  createdAt: text("created_at").notNull()
}, table => ({
  agentVersionIdx: uniqueIndex("agent_versions_agent_version_idx").on(table.agentId, table.version),
  workspaceAgentIdx: index("agent_versions_workspace_agent_idx").on(table.workspaceId, table.agentId)
}));

export const agentRuns = sqliteTable("agent_runs", {
  id: text("id").primaryKey(),
  workspaceId,
  agentId: text("agent_id").notNull(),
  agentVersionId: text("agent_version_id"),
  trigger: text("trigger").notNull(),
  status: text("status").notNull(),
  inputSummary: text("input_summary").notNull().default(""),
  outputSummary: text("output_summary"),
  errorMessage: text("error_message"),
  traceR2Key: text("trace_r2_key"),
  metadataJson: text("metadata_json").notNull().default("{}"),
  queuedAt: text("queued_at").notNull(),
  startedAt: text("started_at"),
  completedAt: text("completed_at"),
  cancelledAt: text("cancelled_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
}, table => ({
  listIdx: index("agent_runs_list_idx").on(table.workspaceId, table.agentId, table.status, table.createdAt),
  statusIdx: index("agent_runs_status_idx").on(table.workspaceId, table.status, table.createdAt)
}));

export const agentRunSteps = sqliteTable("agent_run_steps", {
  id: text("id").primaryKey(),
  workspaceId,
  runId: text("run_id").notNull(),
  seq: integer("seq").notNull(),
  type: text("type").notNull(),
  status: text("status").notNull(),
  title: text("title").notNull(),
  summary: text("summary"),
  payloadR2Key: text("payload_r2_key"),
  latencyMs: integer("latency_ms"),
  errorMessage: text("error_message"),
  createdAt: text("created_at").notNull()
}, table => ({
  runSeqIdx: uniqueIndex("agent_run_steps_run_seq_idx").on(table.runId, table.seq),
  workspaceRunIdx: index("agent_run_steps_workspace_run_idx").on(table.workspaceId, table.runId)
}));

export const tasks = sqliteTable("tasks", {
  id: text("id").primaryKey(),
  workspaceId,
  agentId: text("agent_id"),
  runId: text("run_id"),
  title: text("title").notNull(),
  status: text("status").notNull(),
  priority: integer("priority").notNull().default(100),
  retryCount: integer("retry_count").notNull().default(0),
  maxRetries: integer("max_retries").notNull().default(3),
  dueAt: text("due_at"),
  payloadJson: text("payload_json").notNull().default("{}"),
  ...timestamps
}, table => ({
  queueIdx: index("tasks_queue_idx").on(table.workspaceId, table.status, table.priority, table.createdAt)
}));

export const schedules = sqliteTable("schedules", {
  id: text("id").primaryKey(),
  workspaceId,
  agentId: text("agent_id").notNull(),
  name: text("name").notNull(),
  cron: text("cron").notNull(),
  timezone: text("timezone").notNull().default("UTC"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  nextRunAt: text("next_run_at"),
  payloadJson: text("payload_json").notNull().default("{}"),
  ...timestamps
}, table => ({
  dueIdx: index("schedules_due_idx").on(table.enabled, table.nextRunAt)
}));

export const skills = sqliteTable("skills", {
  id: text("id").primaryKey(),
  workspaceId,
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  status: text("status").notNull().default("active"),
  activeVersionId: text("active_version_id"),
  ...timestamps
}, table => ({
  slugIdx: uniqueIndex("skills_workspace_slug_idx").on(table.workspaceId, table.slug)
}));

export const skillVersions = sqliteTable("skill_versions", {
  id: text("id").primaryKey(),
  workspaceId,
  skillId: text("skill_id").notNull(),
  version: text("version").notNull(),
  runtimeType: text("runtime_type").notNull(),
  instructions: text("instructions").notNull().default(""),
  inputSchemaJson: text("input_schema_json").notNull().default("{}"),
  outputSchemaJson: text("output_schema_json").notNull().default("{}"),
  permissionsJson: text("permissions_json").notNull().default("[]"),
  dependenciesJson: text("dependencies_json").notNull().default("[]"),
  compatibilityJson: text("compatibility_json").notNull().default("{}"),
  bundleR2Key: text("bundle_r2_key"),
  createdAt: text("created_at").notNull()
}, table => ({
  skillVersionIdx: uniqueIndex("skill_versions_skill_version_idx").on(table.skillId, table.version)
}));

export const agentSkills = sqliteTable("agent_skills", {
  id: text("id").primaryKey(),
  workspaceId,
  agentId: text("agent_id").notNull(),
  skillId: text("skill_id").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  permissionsJson: text("permissions_json").notNull().default("[]"),
  ...timestamps
}, table => ({
  agentSkillIdx: uniqueIndex("agent_skills_agent_skill_idx").on(table.agentId, table.skillId)
}));

export const tools = sqliteTable("tools", {
  id: text("id").primaryKey(),
  workspaceId,
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  type: text("type").notNull(),
  configJson: text("config_json").notNull().default("{}"),
  permissionsJson: text("permissions_json").notNull().default("[]"),
  ...timestamps
}, table => ({
  slugIdx: uniqueIndex("tools_workspace_slug_idx").on(table.workspaceId, table.slug)
}));

export const agentTools = sqliteTable("agent_tools", {
  id: text("id").primaryKey(),
  workspaceId,
  agentId: text("agent_id").notNull(),
  toolId: text("tool_id").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  permissionsJson: text("permissions_json").notNull().default("[]"),
  ...timestamps
}, table => ({
  agentToolIdx: uniqueIndex("agent_tools_agent_tool_idx").on(table.agentId, table.toolId)
}));

export const memoryRecords = sqliteTable("memory_records", {
  id: text("id").primaryKey(),
  workspaceId,
  agentId: text("agent_id"),
  userId: text("user_id"),
  channelId: text("channel_id"),
  runId: text("run_id"),
  type: text("type").notNull(),
  scopeType: text("scope_type").notNull(),
  scopeId: text("scope_id").notNull(),
  title: text("title").notNull().default(""),
  summary: text("summary").notNull().default(""),
  visibility: text("visibility").notNull().default("workspace"),
  source: text("source").notNull().default("system"),
  importance: real("importance").notNull().default(0),
  r2Key: text("r2_key"),
  expiresAt: text("expires_at"),
  disabledAt: text("disabled_at"),
  ...timestamps
}, table => ({
  scopeIdx: index("memory_records_scope_idx").on(table.workspaceId, table.scopeType, table.scopeId, table.type),
  retentionIdx: index("memory_records_retention_idx").on(table.workspaceId, table.expiresAt)
}));

export const memoryLinks = sqliteTable("memory_links", {
  id: text("id").primaryKey(),
  workspaceId,
  memoryId: text("memory_id").notNull(),
  linkedType: text("linked_type").notNull(),
  linkedId: text("linked_id").notNull(),
  createdAt: text("created_at").notNull()
}, table => ({
  linkedIdx: index("memory_links_linked_idx").on(table.workspaceId, table.linkedType, table.linkedId)
}));

export const vectorIndexReferences = sqliteTable("vector_index_references", {
  id: text("id").primaryKey(),
  workspaceId,
  memoryId: text("memory_id").notNull(),
  provider: text("provider").notNull(),
  indexName: text("index_name").notNull(),
  vectorId: text("vector_id").notNull(),
  metadataJson: text("metadata_json").notNull().default("{}"),
  createdAt: text("created_at").notNull()
}, table => ({
  memoryIdx: index("vector_refs_memory_idx").on(table.workspaceId, table.memoryId)
}));

export const knowledgeSources = sqliteTable("knowledge_sources", {
  id: text("id").primaryKey(),
  workspaceId,
  provider: text("provider").notNull().default("cloudflare-ai-search"),
  type: text("type").notNull(),
  displayName: text("display_name").notNull(),
  status: text("status").notNull().default("active"),
  visibility: text("visibility").notNull().default("agent_shared"),
  sourceUrl: text("source_url"),
  fileName: text("file_name"),
  mimeType: text("mime_type"),
  fileR2Key: text("file_r2_key"),
  aiSearchInstanceId: text("ai_search_instance_id").notNull(),
  configJson: text("config_json").notNull().default("{}"),
  syncStatus: text("sync_status").notNull().default("pending"),
  lastSyncedAt: text("last_synced_at"),
  lastIndexedAt: text("last_indexed_at"),
  createdBy: text("created_by"),
  ...timestamps
}, table => ({
  workspaceIdx: index("knowledge_sources_workspace_idx").on(table.workspaceId, table.status, table.updatedAt),
  instanceIdx: uniqueIndex("knowledge_sources_workspace_instance_idx").on(table.workspaceId, table.aiSearchInstanceId),
}));

export const knowledgeBindings = sqliteTable("knowledge_bindings", {
  id: text("id").primaryKey(),
  workspaceId,
  sourceId: text("source_id").notNull(),
  agentId: text("agent_id").notNull(),
  userId: text("user_id"),
  visibility: text("visibility").notNull().default("agent_shared"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, table => ({
  agentIdx: index("knowledge_bindings_agent_idx").on(table.workspaceId, table.agentId, table.enabled, table.visibility),
  userIdx: index("knowledge_bindings_user_idx").on(table.workspaceId, table.userId, table.enabled),
}));

export const knowledgeDocuments = sqliteTable("knowledge_documents", {
  id: text("id").primaryKey(),
  workspaceId,
  sourceId: text("source_id").notNull(),
  remoteItemId: text("remote_item_id").notNull(),
  key: text("key").notNull(),
  title: text("title"),
  status: text("status").notNull().default("queued"),
  chunkCount: integer("chunk_count"),
  metadataJson: text("metadata_json").notNull().default("{}"),
  lastSeenAt: text("last_seen_at"),
  ...timestamps,
}, table => ({
  remoteIdx: uniqueIndex("knowledge_documents_remote_idx").on(table.sourceId, table.remoteItemId),
  sourceIdx: index("knowledge_documents_source_idx").on(table.workspaceId, table.sourceId, table.status, table.updatedAt),
}));

export const files = sqliteTable("files", {
  id: text("id").primaryKey(),
  workspaceId,
  ownerUserId: text("owner_user_id"),
  runId: text("run_id"),
  messageId: text("message_id"),
  name: text("name").notNull(),
  mimeType: text("mime_type"),
  sizeBytes: integer("size_bytes"),
  sha256: text("sha256"),
  r2Key: text("r2_key").notNull(),
  ...timestamps
}, table => ({
  workspaceIdx: index("files_workspace_idx").on(table.workspaceId, table.createdAt)
}));

export const artifacts = sqliteTable("artifacts", {
  id: text("id").primaryKey(),
  workspaceId,
  runId: text("run_id").notNull(),
  name: text("name").notNull(),
  mimeType: text("mime_type"),
  r2Key: text("r2_key").notNull(),
  metadataJson: text("metadata_json").notNull().default("{}"),
  createdAt: text("created_at").notNull()
}, table => ({
  runIdx: index("artifacts_run_idx").on(table.workspaceId, table.runId)
}));

export const messagingAccounts = sqliteTable("messaging_accounts", {
  id: text("id").primaryKey(),
  workspaceId,
  platform: text("platform").notNull(),
  displayName: text("display_name").notNull(),
  externalAccountId: text("external_account_id"),
  status: text("status").notNull().default("active"),
  secretRef: text("secret_ref"),
  configJson: text("config_json").notNull().default("{}"),
  ...timestamps
}, table => ({
  platformIdx: index("messaging_accounts_platform_idx").on(table.workspaceId, table.platform)
}));

export const messagingChannels = sqliteTable("messaging_channels", {
  id: text("id").primaryKey(),
  workspaceId,
  accountId: text("account_id").notNull(),
  platform: text("platform").notNull(),
  externalChannelId: text("external_channel_id").notNull(),
  name: text("name"),
  permissionsJson: text("permissions_json").notNull().default("[]"),
  ...timestamps
}, table => ({
  externalIdx: uniqueIndex("messaging_channels_external_idx").on(table.platform, table.externalChannelId)
}));

export const telegramBindings = sqliteTable("telegram_bindings", {
  id: text("id").primaryKey(),
  workspaceId,
  accountId: text("account_id").notNull(),
  channelId: text("channel_id").notNull(),
  agentId: text("agent_id").notNull(),
  chatId: text("chat_id").notNull(),
  threadId: text("thread_id"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  permissionsJson: text("permissions_json").notNull().default("[]"),
  ...timestamps
}, table => ({
  chatIdx: index("telegram_bindings_chat_idx").on(table.chatId, table.threadId),
  workspaceIdx: index("telegram_bindings_workspace_idx").on(table.workspaceId, table.enabled)
}));

export const inboundBindings = sqliteTable("inbound_bindings", {
  id: text("id").primaryKey(),
  workspaceId,
  accountId: text("account_id").notNull(),
  channelId: text("channel_id").notNull(),
  agentId: text("agent_id").notNull(),
  platform: text("platform").notNull(),
  externalChannelId: text("external_channel_id").notNull(),
  externalThreadId: text("external_thread_id").notNull().default(""),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  permissionsJson: text("permissions_json").notNull().default("[]"),
  ...timestamps
}, table => ({
  lookupIdx: uniqueIndex("inbound_bindings_lookup_idx").on(
    table.platform,
    table.externalChannelId,
    table.externalThreadId,
  ),
  workspaceIdx: index("inbound_bindings_workspace_idx").on(
    table.workspaceId,
    table.platform,
    table.enabled,
  ),
}));

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  workspaceId,
  platform: text("platform").notNull(),
  channelId: text("channel_id").notNull(),
  runId: text("run_id"),
  direction: text("direction").notNull(),
  externalMessageId: text("external_message_id").notNull(),
  externalThreadId: text("external_thread_id"),
  senderExternalId: text("sender_external_id"),
  summary: text("summary").notNull().default(""),
  bodyR2Key: text("body_r2_key"),
  rawR2Key: text("raw_r2_key"),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: text("created_at").notNull()
}, table => ({
  idemIdx: uniqueIndex("messages_idempotency_idx").on(table.idempotencyKey),
  channelIdx: index("messages_channel_idx").on(table.workspaceId, table.channelId, table.createdAt)
}));

export const approvals = sqliteTable("approvals", {
  id: text("id").primaryKey(),
  workspaceId,
  runId: text("run_id").notNull(),
  requestedBy: text("requested_by"),
  actionType: text("action_type").notNull(),
  riskLevel: text("risk_level").notNull().default("medium"),
  status: text("status").notNull().default("pending"),
  payloadJson: text("payload_json").notNull().default("{}"),
  decidedBy: text("decided_by"),
  decidedAt: text("decided_at"),
  expiresAt: text("expires_at"),
  ...timestamps
}, table => ({
  statusIdx: index("approvals_status_idx").on(table.workspaceId, table.status, table.createdAt),
  runIdx: index("approvals_run_idx").on(table.runId)
}));

export const webhooks = sqliteTable("webhooks", {
  id: text("id").primaryKey(),
  workspaceId,
  name: text("name").notNull(),
  secretHash: text("secret_hash"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  targetAgentId: text("target_agent_id"),
  ...timestamps
});

export const queueJobs = sqliteTable("queue_jobs", {
  id: text("id").primaryKey(),
  workspaceId,
  queueName: text("queue_name").notNull(),
  runId: text("run_id"),
  status: text("status").notNull(),
  attempts: integer("attempts").notNull().default(0),
  payloadJson: text("payload_json").notNull().default("{}"),
  lastError: text("last_error"),
  availableAt: text("available_at"),
  ...timestamps
}, table => ({
  statusIdx: index("queue_jobs_status_idx").on(table.workspaceId, table.queueName, table.status, table.createdAt)
}));

export const workflowRuns = sqliteTable("workflow_runs", {
  id: text("id").primaryKey(),
  workspaceId,
  runId: text("run_id").notNull(),
  workflowName: text("workflow_name").notNull(),
  instanceId: text("instance_id").notNull(),
  status: text("status").notNull(),
  metadataJson: text("metadata_json").notNull().default("{}"),
  ...timestamps
}, table => ({
  runIdx: index("workflow_runs_run_idx").on(table.workspaceId, table.runId)
}));

export const auditLogs = sqliteTable("audit_logs", {
  id: text("id").primaryKey(),
  workspaceId,
  actorId: text("actor_id"),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  ip: text("ip"),
  metadataJson: text("metadata_json").notNull().default("{}"),
  createdAt: text("created_at").notNull()
}, table => ({
  listIdx: index("audit_logs_list_idx").on(table.workspaceId, table.createdAt)
}));

export const usageEvents = sqliteTable("usage_events", {
  id: text("id").primaryKey(),
  workspaceId,
  agentId: text("agent_id"),
  runId: text("run_id"),
  provider: text("provider"),
  model: text("model"),
  eventType: text("event_type").notNull(),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  costUsd: real("cost_usd").notNull().default(0),
  latencyMs: integer("latency_ms"),
  metadataJson: text("metadata_json").notNull().default("{}"),
  createdAt: text("created_at").notNull()
}, table => ({
  rollupIdx: index("usage_events_rollup_idx").on(table.workspaceId, table.eventType, table.createdAt)
}));

export const providerCredentials = sqliteTable("provider_credentials", {
  id: text("id").primaryKey(),
  workspaceId,
  provider: text("provider").notNull(),
  name: text("name").notNull(),
  secretRef: text("secret_ref").notNull(),
  configJson: text("config_json").notNull().default("{}"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  ...timestamps
}, table => ({
  providerIdx: index("provider_credentials_provider_idx").on(table.workspaceId, table.provider)
}));

export const systemSettings = sqliteTable("system_settings", {
  id: text("id").primaryKey(),
  workspaceId,
  key: text("key").notNull(),
  valueJson: text("value_json").notNull(),
  ...timestamps
}, table => ({
  keyIdx: uniqueIndex("system_settings_key_idx").on(table.workspaceId, table.key)
}));
