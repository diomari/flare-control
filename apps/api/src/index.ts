import { AgentInput, DEFAULT_AGENT_SYSTEM_PROMPT, RunInput, SkillInput, hasPermission, newId, nowIso } from "@agentic/core";
import type { AuthContext } from "@agentic/core";
import { log } from "@agentic/observability";
import { TelegramAdapter, verifyTelegramSecret } from "@agentic/telegram";
import { zValidator } from "@hono/zod-validator";
import type { Context } from "hono";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

type Env = {
  DB: D1Database;
  OBJECTS: R2Bucket;
  WEBHOOK_EVENTS: Queue;
  AGENT_RUNS: Queue;
  MEMORY_INDEX: Queue;
  NOTIFICATIONS: Queue;
  VECTOR: VectorizeIndex;
  AI: Ai;
  DEFAULT_WORKSPACE_NAME: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
};

type Bindings = { Bindings: Env; Variables: { auth: AuthContext } };

const app = new Hono<Bindings>();

app.use("*", cors());

app.get("/health", c => c.json({ ok: true, service: "agentic-api", time: nowIso() }));

app.get("/api/auth/session", async c => {
  const auth = await ensureSession(c.env.DB, c.req.raw, c.env.DEFAULT_WORKSPACE_NAME);
  return c.json({ user: { id: auth.userId, email: auth.email }, workspaceId: auth.workspaceId, role: auth.role, permissions: auth.permissions });
});

app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/integrations/telegram/webhook") {
    return next();
  }
  const auth = await ensureSession(c.env.DB, c.req.raw, c.env.DEFAULT_WORKSPACE_NAME);
  c.set("auth", auth);
  await next();
});

app.get("/api/workspaces", async c => {
  const auth = c.get("auth");
  const rows = await c.env.DB.prepare(`
    SELECT w.id, w.name, w.slug
    FROM workspaces w
    JOIN workspace_members wm ON wm.workspace_id = w.id
    WHERE wm.user_id = ? AND wm.status = 'active'
    ORDER BY w.created_at DESC
  `).bind(auth.userId).all();
  return c.json({ workspaces: rows.results ?? [] });
});

app.get("/api/workspaces/:workspaceId/overview", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "agent.read");
  const workspaceId = c.req.param("workspaceId");
  const [agents, runs, failed, skills, messages, approvals] = await Promise.all([
    count(c.env.DB, "agents", workspaceId, "deleted_at IS NULL"),
    count(c.env.DB, "agent_runs", workspaceId, "1 = 1"),
    count(c.env.DB, "agent_runs", workspaceId, "status = 'failed'"),
    count(c.env.DB, "skills", workspaceId, "deleted_at IS NULL"),
    count(c.env.DB, "messages", workspaceId, "1 = 1"),
    count(c.env.DB, "approvals", workspaceId, "status = 'pending'")
  ]);
  return c.json({ agents, runs, failedRuns: failed, installedSkills: skills, messages, pendingApprovals: approvals });
});

app.get("/api/workspaces/:workspaceId/agents", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "agent.read");
  const rows = await c.env.DB.prepare(`
    SELECT id, name, description, status, active_version_id, created_at, updated_at
    FROM agents
    WHERE workspace_id = ? AND deleted_at IS NULL
    ORDER BY updated_at DESC
    LIMIT 100
  `).bind(c.req.param("workspaceId")).all();
  return c.json({ agents: rows.results ?? [] });
});

app.post("/api/workspaces/:workspaceId/agents", zValidator("json", AgentInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "agent.write");
  const input = c.req.valid("json");
  const now = nowIso();
  const agentId = newId("agent");
  const versionId = newId("agentver");
  const systemPrompt = input.systemPrompt.trim() ? input.systemPrompt : DEFAULT_AGENT_SYSTEM_PROMPT;

  await c.env.DB.batch([
    c.env.DB.prepare(`
      INSERT INTO agents (id, workspace_id, active_version_id, name, description, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
    `).bind(agentId, auth.workspaceId, versionId, input.name, input.description, now, now),
    c.env.DB.prepare(`
      INSERT INTO agent_versions (
        id, workspace_id, agent_id, version, role, instructions, system_prompt, model_provider,
        model_name, model_settings_json, memory_settings_json, permissions_json, created_by, created_at
      ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      versionId,
      auth.workspaceId,
      agentId,
      input.role,
      input.instructions,
      systemPrompt,
      input.modelProvider,
      input.modelName,
      JSON.stringify(input.modelSettings),
      JSON.stringify(input.memorySettings),
      JSON.stringify(input.permissions),
      auth.userId,
      now
    ),
    audit(c.env.DB, auth, "agent.create", "agent", agentId, c.req.raw)
  ]);

  return c.json({ agentId, activeVersionId: versionId, status: "active" }, 201);
});

app.get("/api/workspaces/:workspaceId/agents/:agentId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "agent.read");
  const agent = await c.env.DB.prepare(`
    SELECT a.*, av.role, av.instructions, av.system_prompt, av.model_provider, av.model_name,
           av.model_settings_json, av.memory_settings_json, av.permissions_json
    FROM agents a
    LEFT JOIN agent_versions av ON av.id = a.active_version_id
    WHERE a.workspace_id = ? AND a.id = ? AND a.deleted_at IS NULL
  `).bind(auth.workspaceId, c.req.param("agentId")).first();
  if (!agent) throw new HTTPException(404, { message: "Agent not found" });
  return c.json({ agent });
});

app.post("/api/workspaces/:workspaceId/agents/:agentId/runs", zValidator("json", RunInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "agent.run");
  const run = await createRun(c.env.DB, auth, c.req.param("agentId"), c.req.valid("json"));
  await c.env.AGENT_RUNS.send({ type: "run.execute", runId: run.runId, workspaceId: auth.workspaceId });
  await c.env.DB.batch([
    audit(c.env.DB, auth, "run.enqueue", "agent_run", run.runId, c.req.raw),
    c.env.DB.prepare(`
      INSERT INTO queue_jobs (id, workspace_id, queue_name, run_id, status, payload_json, created_at, updated_at)
      VALUES (?, ?, 'agent-runs', ?, 'queued', ?, ?, ?)
    `).bind(newId("qjob"), auth.workspaceId, run.runId, JSON.stringify({ type: "run.execute" }), nowIso(), nowIso())
  ]);
  return c.json({ ...run, links: { inspect: `/runs/${run.runId}` } }, 202);
});

app.get("/api/workspaces/:workspaceId/runs", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "run.inspect");
  const rows = await c.env.DB.prepare(`
    SELECT r.id, r.agent_id, a.name AS agent_name, r.trigger, r.status, r.input_summary, r.output_summary,
           r.error_message, r.queued_at, r.started_at, r.completed_at, r.created_at
    FROM agent_runs r
    LEFT JOIN agents a ON a.id = r.agent_id
    WHERE r.workspace_id = ?
    ORDER BY r.created_at DESC
    LIMIT 100
  `).bind(auth.workspaceId).all();
  return c.json({ runs: rows.results ?? [] });
});

app.get("/api/workspaces/:workspaceId/runs/:runId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "run.inspect");
  const run = await c.env.DB.prepare("SELECT * FROM agent_runs WHERE workspace_id = ? AND id = ?")
    .bind(auth.workspaceId, c.req.param("runId"))
    .first();
  if (!run) throw new HTTPException(404, { message: "Run not found" });
  const steps = await c.env.DB.prepare("SELECT * FROM agent_run_steps WHERE workspace_id = ? AND run_id = ? ORDER BY seq ASC")
    .bind(auth.workspaceId, c.req.param("runId"))
    .all();
  return c.json({ run, steps: steps.results ?? [] });
});

app.post("/api/workspaces/:workspaceId/runs/:runId/cancel", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "agent.run");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE agent_runs SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ?")
      .bind(now, now, auth.workspaceId, c.req.param("runId")),
    audit(c.env.DB, auth, "run.cancel", "agent_run", c.req.param("runId"), c.req.raw)
  ]);
  return c.json({ runId: c.req.param("runId"), status: "cancelled" });
});

app.get("/api/workspaces/:workspaceId/skills", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "skill.manage");
  const rows = await c.env.DB.prepare(`
    SELECT s.id, s.slug, s.name, s.description, s.status, sv.version, sv.runtime_type
    FROM skills s
    LEFT JOIN skill_versions sv ON sv.id = s.active_version_id
    WHERE s.workspace_id = ? AND s.deleted_at IS NULL
    ORDER BY s.updated_at DESC
    LIMIT 100
  `).bind(auth.workspaceId).all();
  return c.json({ skills: rows.results ?? [] });
});

app.post("/api/workspaces/:workspaceId/skills", zValidator("json", SkillInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "skill.manage");
  const input = c.req.valid("json");
  const skillId = newId("skill");
  const versionId = newId("skillver");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      INSERT INTO skills (id, workspace_id, slug, name, description, status, active_version_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)
    `).bind(skillId, auth.workspaceId, input.slug, input.name, input.description, versionId, now, now),
    c.env.DB.prepare(`
      INSERT INTO skill_versions (
        id, workspace_id, skill_id, version, runtime_type, instructions, input_schema_json,
        output_schema_json, permissions_json, created_at
      ) VALUES (?, ?, ?, '0.1.0', ?, ?, ?, ?, ?, ?)
    `).bind(
      versionId,
      auth.workspaceId,
      skillId,
      input.runtimeType,
      input.instructions,
      JSON.stringify(input.inputSchema),
      JSON.stringify(input.outputSchema),
      JSON.stringify(input.permissions),
      now
    ),
    audit(c.env.DB, auth, "skill.create", "skill", skillId, c.req.raw)
  ]);
  return c.json({ skillId, activeVersionId: versionId }, 201);
});

app.get("/api/workspaces/:workspaceId/memory", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "memory.manage");
  const rows = await c.env.DB.prepare(`
    SELECT id, agent_id, user_id, channel_id, run_id, type, scope_type, scope_id, title, summary,
           visibility, source, importance, expires_at, disabled_at, created_at
    FROM memory_records
    WHERE workspace_id = ? AND deleted_at IS NULL
    ORDER BY importance DESC, created_at DESC
    LIMIT 100
  `).bind(auth.workspaceId).all();
  return c.json({ memory: rows.results ?? [] });
});

app.get("/api/workspaces/:workspaceId/approvals", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "approval.write");
  const rows = await c.env.DB.prepare("SELECT * FROM approvals WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100")
    .bind(auth.workspaceId)
    .all();
  return c.json({ approvals: rows.results ?? [] });
});

app.post("/api/workspaces/:workspaceId/approvals/:approvalId/approve", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "approval.write");
  await decideApproval(c.env.DB, auth, c.req.param("approvalId"), "approved", c.req.raw);
  return c.json({ approvalId: c.req.param("approvalId"), status: "approved" });
});

app.post("/api/workspaces/:workspaceId/approvals/:approvalId/deny", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "approval.write");
  await decideApproval(c.env.DB, auth, c.req.param("approvalId"), "denied", c.req.raw);
  return c.json({ approvalId: c.req.param("approvalId"), status: "denied" });
});

app.get("/api/workspaces/:workspaceId/messages", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "integration.manage");
  const rows = await c.env.DB.prepare("SELECT * FROM messages WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100")
    .bind(auth.workspaceId)
    .all();
  return c.json({ messages: rows.results ?? [] });
});

app.post("/api/integrations/telegram/webhook", async c => {
  if (!verifyTelegramSecret(c.req.raw, c.env.TELEGRAM_WEBHOOK_SECRET)) {
    throw new HTTPException(401, { message: "Invalid Telegram webhook secret" });
  }

  const adapter = new TelegramAdapter(c.env.TELEGRAM_BOT_TOKEN);
  const inbound = await adapter.normalizeInbound(c.req.raw.clone());
  const binding = await c.env.DB.prepare(`
    SELECT tb.*, mc.id AS channel_id
    FROM telegram_bindings tb
    JOIN messaging_channels mc ON mc.id = tb.channel_id
    WHERE tb.chat_id = ? AND tb.enabled = 1
    LIMIT 1
  `).bind(inbound.channelExternalId).first<Record<string, string>>();

  if (!binding) {
    log("warn", "telegram.unbound_chat", { chatId: inbound.channelExternalId });
    await maybeSendUnboundChatHelp(adapter, inbound.channelExternalId);
    return c.json({ ok: true, ignored: "unbound_chat" });
  }

  const messageId = newId("msg");
  const now = nowIso();
  const rawKey = `workspaces/${binding.workspace_id}/messages/${binding.channel_id}/${messageId}/raw.json`;
  await c.env.OBJECTS.put(rawKey, JSON.stringify(inbound.raw), { httpMetadata: { contentType: "application/json" } });
  await c.env.DB.prepare(`
    INSERT OR IGNORE INTO messages (
      id, workspace_id, platform, channel_id, direction, external_message_id, sender_external_id,
      summary, raw_r2_key, idempotency_key, created_at
    ) VALUES (?, ?, 'telegram', ?, 'inbound', ?, ?, ?, ?, ?, ?)
  `).bind(
    messageId,
    binding.workspace_id,
    binding.channel_id,
    inbound.externalMessageId,
    inbound.senderExternalId,
    inbound.text.slice(0, 500),
    rawKey,
    `telegram:${inbound.externalMessageId}`,
    now
  ).run();

  await c.env.WEBHOOK_EVENTS.send({
    type: "telegram.message",
    workspaceId: binding.workspace_id,
    agentId: binding.agent_id,
    channelId: binding.channel_id,
    messageId,
    text: inbound.text,
    channelExternalId: inbound.channelExternalId
  });
  await c.env.DB.prepare(`
    INSERT INTO queue_jobs (id, workspace_id, queue_name, run_id, status, payload_json, created_at, updated_at)
    VALUES (?, ?, 'webhook-events', NULL, 'queued', ?, ?, ?)
  `).bind(
    newId("qjob"),
    binding.workspace_id,
    JSON.stringify({ type: "telegram.message", messageId, channelExternalId: inbound.channelExternalId }),
    now,
    now
  ).run();

  return c.json({ ok: true });
});

app.get("/api/workspaces/:workspaceId/usage", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "run.inspect");
  const rows = await c.env.DB.prepare(`
    SELECT event_type, provider, model, COUNT(*) AS events, SUM(input_tokens) AS input_tokens,
           SUM(output_tokens) AS output_tokens, SUM(cost_usd) AS cost_usd
    FROM usage_events
    WHERE workspace_id = ?
    GROUP BY event_type, provider, model
    ORDER BY events DESC
  `).bind(auth.workspaceId).all();
  return c.json({ usage: rows.results ?? [] });
});

app.onError((error, c) => {
  const status = error instanceof HTTPException ? error.status : 500;
  const message = error instanceof Error ? error.message : "Unknown error";
  log(status >= 500 ? "error" : "warn", "api.error", { status, path: c.req.path, message });
  return c.json({ error: message }, status);
});

async function ensureSession(db: D1Database, request: Request, defaultWorkspaceName: string): Promise<AuthContext> {
  const email = request.headers.get("cf-access-authenticated-user-email")
    ?? request.headers.get("x-user-email")
    ?? "local-admin@example.com";
  const subject = request.headers.get("cf-access-user-id") ?? email;
  const now = nowIso();

  let user = await db.prepare("SELECT id, email FROM users WHERE email = ?").bind(email).first<{ id: string; email: string }>();
  if (!user) {
    const userId = newId("user");
    const workspaceId = newId("ws");
    const roleId = newId("role");
    await db.batch([
      db.prepare("INSERT INTO users (id, email, access_subject, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .bind(userId, email, subject, now, now),
      db.prepare("INSERT INTO workspaces (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .bind(workspaceId, defaultWorkspaceName, "default", now, now),
      db.prepare("INSERT INTO roles (id, workspace_id, name, permissions_json, created_at, updated_at) VALUES (?, ?, 'Owner', ?, ?, ?)")
        .bind(roleId, workspaceId, JSON.stringify(["workspace.admin"]), now, now),
      db.prepare("INSERT INTO workspace_members (id, workspace_id, user_id, role_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)")
        .bind(newId("member"), workspaceId, userId, roleId, now, now)
    ]);
    user = { id: userId, email };
  }

  const membership = await db.prepare(`
    SELECT wm.workspace_id, r.name AS role, r.permissions_json
    FROM workspace_members wm
    JOIN roles r ON r.id = wm.role_id
    WHERE wm.user_id = ? AND wm.status = 'active'
    ORDER BY wm.created_at ASC
    LIMIT 1
  `).bind(user.id).first<{ workspace_id: string; role: string; permissions_json: string }>();

  if (!membership) throw new HTTPException(403, { message: "No workspace membership" });
  return {
    userId: user.id,
    email: user.email,
    workspaceId: membership.workspace_id,
    role: membership.role,
    permissions: JSON.parse(membership.permissions_json) as string[]
  };
}

function requireWorkspace(c: Context<Bindings>): AuthContext {
  const auth = c.get("auth");
  const workspaceId = c.req.param("workspaceId");
  if (auth.workspaceId !== workspaceId) {
    throw new HTTPException(403, { message: "Workspace access denied" });
  }
  return auth;
}

function requirePermission(auth: AuthContext, permission: string): void {
  if (!hasPermission(auth, permission)) {
    throw new HTTPException(403, { message: `Missing permission: ${permission}` });
  }
}

async function count(db: D1Database, table: string, workspaceId: string, where: string): Promise<number> {
  const allowedTables = new Set(["agents", "agent_runs", "skills", "messages", "approvals"]);
  if (!allowedTables.has(table)) throw new Error("Invalid count table");
  const row = await db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE workspace_id = ? AND ${where}`).bind(workspaceId).first<{ count: number }>();
  return row?.count ?? 0;
}

async function createRun(db: D1Database, auth: AuthContext, agentId: string, input: RunInput): Promise<{ runId: string; status: "queued"; agentId: string; queuedAt: string }> {
  const agent = await db.prepare("SELECT id, active_version_id FROM agents WHERE workspace_id = ? AND id = ? AND status != 'archived' AND deleted_at IS NULL")
    .bind(auth.workspaceId, agentId)
    .first<{ id: string; active_version_id: string | null }>();
  if (!agent) throw new HTTPException(404, { message: "Agent not found" });

  const now = nowIso();
  const runId = newId("run");
  await db.prepare(`
    INSERT INTO agent_runs (
      id, workspace_id, agent_id, agent_version_id, trigger, status, input_summary,
      metadata_json, queued_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
  `).bind(
    runId,
    auth.workspaceId,
    agentId,
    agent.active_version_id,
    input.trigger,
    input.input.slice(0, 500),
    JSON.stringify({ ...input.metadata, input }),
    now,
    now,
    now
  ).run();

  return { runId, status: "queued", agentId, queuedAt: now };
}

function audit(db: D1Database, auth: AuthContext, action: string, targetType: string, targetId: string, request: Request): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO audit_logs (id, workspace_id, actor_id, action, target_type, target_id, ip, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?)
  `).bind(
    newId("audit"),
    auth.workspaceId,
    auth.userId,
    action,
    targetType,
    targetId,
    request.headers.get("cf-connecting-ip"),
    nowIso()
  );
}

async function decideApproval(db: D1Database, auth: AuthContext, approvalId: string, status: "approved" | "denied", request: Request): Promise<void> {
  const now = nowIso();
  await db.batch([
    db.prepare("UPDATE approvals SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ?")
      .bind(status, auth.userId, now, now, auth.workspaceId, approvalId),
    audit(db, auth, `approval.${status}`, "approval", approvalId, request)
  ]);
}

async function maybeSendUnboundChatHelp(adapter: TelegramAdapter, chatId: string): Promise<void> {
  try {
    await adapter.sendMessage(
      { platform: "telegram", channelExternalId: chatId },
      {
        text: [
          "This Telegram chat is not bound to an agent yet.",
          "",
          `Chat ID: ${chatId}`,
          "",
          "Set TELEGRAM_CHAT_ID to this value, run the seed script, then redeploy/retry:",
          "pnpm telegram:seed:staging"
        ].join("\n")
      }
    );
  } catch (error) {
    log("warn", "telegram.unbound_help_failed", {
      chatId,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

export default app;
