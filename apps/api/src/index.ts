import { AgentInput, AgentModelUpdateInputSchema, DEFAULT_AGENT_SYSTEM_PROMPT, KnowledgeSourceInput, RunInput, ScheduleInput, ScheduleUpdateInput, TaskInput, TaskUpdateInput, SkillInput, ToolBindingInput, ToolInput, computeNextCronOccurrence, hasPermission, newId, nowIso } from "@agentic/core";
import type { AuthContext } from "@agentic/core";
import { log } from "@agentic/observability";
import { normalizeSmsPhoneNumber, SmsAdapter, verifySmsGateSignature } from "@agentic/sms";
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
  AI_SEARCH: AiSearchNamespace;
  WEBHOOK_EVENTS: Queue;
  AGENT_RUNS: Queue;
  MEMORY_INDEX: Queue;
  NOTIFICATIONS: Queue;
  VECTOR: VectorizeIndex;
  AI: Ai;
  DEFAULT_WORKSPACE_NAME: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
  SMSGATE_WEBHOOK_SIGNING_KEY?: string;
};

type Bindings = { Bindings: Env; Variables: { auth: AuthContext } };

const app = new Hono<Bindings>();

const MessagingAccountInput = z.object({
  platform: z.enum(["sms"]),
  displayName: z.string().min(1).max(120),
  deviceId: z.string().min(1).max(160),
  simNumber: z.number().int().min(1).max(8).optional(),
});

const MessagingChannelInput = z.object({
  accountId: z.string().min(1).max(120),
  platform: z.enum(["sms"]),
  externalChannelId: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
});

const InboundBindingInput = z.object({
  accountId: z.string().min(1).max(120),
  channelId: z.string().min(1).max(120),
  agentId: z.string().min(1).max(120),
  platform: z.enum(["sms"]),
  externalChannelId: z.string().min(1).max(120),
});

app.use("*", cors());

app.get("/health", c => c.json({ ok: true, service: "agentic-api", time: nowIso() }));

app.get("/api/auth/session", async c => {
  const auth = await ensureSession(c.env.DB, c.req.raw, c.env.DEFAULT_WORKSPACE_NAME);
  return c.json({ user: { id: auth.userId, email: auth.email }, workspaceId: auth.workspaceId, role: auth.role, permissions: auth.permissions });
});

app.use("/api/*", async (c, next) => {
  if (
    c.req.path === "/api/integrations/telegram/webhook"
    || c.req.path === "/api/integrations/sms/webhook"
  ) {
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
  const [agents, runs, failed, skills, messages, approvals, tasks, schedules] = await Promise.all([
    count(c.env.DB, "agents", workspaceId, "deleted_at IS NULL"),
    count(c.env.DB, "agent_runs", workspaceId, "1 = 1"),
    count(c.env.DB, "agent_runs", workspaceId, "status = 'failed'"),
    count(c.env.DB, "skills", workspaceId, "deleted_at IS NULL"),
    count(c.env.DB, "messages", workspaceId, "1 = 1"),
    count(c.env.DB, "approvals", workspaceId, "status = 'pending'"),
    count(c.env.DB, "tasks", workspaceId, "deleted_at IS NULL"),
    count(c.env.DB, "schedules", workspaceId, "deleted_at IS NULL")
  ]);
  return c.json({ agents, runs, failedRuns: failed, installedSkills: skills, messages, pendingApprovals: approvals, tasks, schedules });
});

app.get("/api/workspaces/:workspaceId/agents", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "agent.read");
  const rows = await c.env.DB.prepare(`
    SELECT
      a.id,
      a.name,
      a.description,
      a.status,
      a.active_version_id,
      av.model_name,
      av.model_provider,
      av.permissions_json,
      (
        SELECT COUNT(*)
        FROM agent_tools at
        WHERE at.workspace_id = a.workspace_id
          AND at.agent_id = a.id
          AND at.enabled = 1
          AND at.deleted_at IS NULL
      ) AS tool_binding_count,
      a.created_at,
      a.updated_at
    FROM agents a
    LEFT JOIN agent_versions av ON av.id = a.active_version_id
    WHERE a.workspace_id = ? AND a.deleted_at IS NULL
    ORDER BY a.updated_at DESC
    LIMIT 100
  `).bind(c.req.param("workspaceId")).all();
  return c.json({
    agents: (rows.results ?? []).map(row => ({
      ...row,
      permissions: parseJsonArray(row.permissions_json)
    }))
  });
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
  return c.json({
    agent: {
      ...agent,
      model_settings: parseJsonRecord(agent.model_settings_json),
      memory_settings: parseJsonRecord(agent.memory_settings_json),
      permissions: parseJsonArray(agent.permissions_json)
    }
  });
});

app.patch("/api/workspaces/:workspaceId/agents/:agentId", zValidator("json", AgentModelUpdateInputSchema), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "agent.write");
  const input = c.req.valid("json");
  const now = nowIso();

  const agent = await c.env.DB.prepare(`
    SELECT a.id, a.active_version_id, av.version, av.role, av.instructions, av.system_prompt, av.model_provider,
           av.model_settings_json, av.memory_settings_json, av.permissions_json, av.created_by
    FROM agents a
    LEFT JOIN agent_versions av ON av.id = a.active_version_id
    WHERE a.workspace_id = ? AND a.id = ? AND a.deleted_at IS NULL
  `).bind(auth.workspaceId, c.req.param("agentId")).first<Record<string, string>>();
  if (!agent) throw new HTTPException(404, { message: "Agent not found" });
  if (!agent.active_version_id) throw new HTTPException(409, { message: "Agent has no active version" });

  const nextVersion = Number(agent.version ?? 1) + 1;
  const versionId = newId("agentver");
  const nextModelName = input.modelName ?? agent.model_name;
  const nextPermissions = input.permissions ? JSON.stringify(input.permissions) : (agent.permissions_json ?? "[]");

  await c.env.DB.batch([
    c.env.DB.prepare(`
      INSERT INTO agent_versions (
        id, workspace_id, agent_id, version, role, instructions, system_prompt, model_provider,
        model_name, model_settings_json, memory_settings_json, permissions_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      versionId,
      auth.workspaceId,
      c.req.param("agentId"),
      nextVersion,
      agent.role ?? "",
      agent.instructions ?? "",
      agent.system_prompt ?? DEFAULT_AGENT_SYSTEM_PROMPT,
      agent.model_provider ?? "workers-ai-gateway",
      nextModelName,
      agent.model_settings_json ?? "{}",
      agent.memory_settings_json ?? "{}",
      nextPermissions,
      agent.created_by ?? auth.userId,
      now
    ),
    c.env.DB.prepare(`
      UPDATE agents
      SET active_version_id = ?, updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(versionId, now, auth.workspaceId, c.req.param("agentId")),
    audit(c.env.DB, auth, "agent.update", "agent", c.req.param("agentId"), c.req.raw)
  ]);

  return c.json({
    agentId: c.req.param("agentId"),
    activeVersionId: versionId,
    status: "updated",
    modelName: nextModelName,
    permissions: parseJsonArray(nextPermissions)
  });
});

app.post("/api/workspaces/:workspaceId/agents/:agentId/memory/clear", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "memory.manage");
  const agentId = c.req.param("agentId");
  const agent = await c.env.DB.prepare(`
    SELECT id
    FROM agents
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, agentId).first<{ id: string }>();
  if (!agent) throw new HTTPException(404, { message: "Agent not found" });

  const memoryRows = await c.env.DB.prepare(`
    SELECT id, r2_key
    FROM memory_records
    WHERE workspace_id = ? AND agent_id = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, agentId).all<{ id: string; r2_key: string | null }>();

  const memoryIds = (memoryRows.results ?? []).map((row) => row.id);
  const r2Keys = [...new Set(
    (memoryRows.results ?? [])
      .map((row) => row.r2_key)
      .filter((value): value is string => typeof value === "string" && value.length > 0),
  )];

  let memoryLinksDeleted = 0;
  let vectorRefsDeleted = 0;
  let r2ObjectsDeleted = 0;

  if (memoryIds.length > 0) {
    for (const memoryId of memoryIds) {
      const linksResult = await c.env.DB.prepare(`
        DELETE FROM memory_links
        WHERE workspace_id = ? AND memory_id = ?
      `).bind(auth.workspaceId, memoryId).run();
      memoryLinksDeleted += linksResult.meta?.changes ?? 0;

      const vectorResult = await c.env.DB.prepare(`
        DELETE FROM vector_index_references
        WHERE workspace_id = ? AND memory_id = ?
      `).bind(auth.workspaceId, memoryId).run();
      vectorRefsDeleted += vectorResult.meta?.changes ?? 0;
    }
  }

  if (r2Keys.length > 0) {
    const deleted = await Promise.allSettled(
      r2Keys.map(async (key) => {
        await c.env.OBJECTS.delete(key);
      }),
    );
    r2ObjectsDeleted = deleted.filter((result) => result.status === "fulfilled").length;
  }

  const now = nowIso();
  const memoryUpdate = await c.env.DB.prepare(`
    UPDATE memory_records
    SET deleted_at = ?, updated_at = ?
    WHERE workspace_id = ? AND agent_id = ? AND deleted_at IS NULL
  `).bind(now, now, auth.workspaceId, agentId).run();

  await audit(c.env.DB, auth, "memory.clear", "agent", agentId, c.req.raw).run();

  return c.json({
    agentId,
    status: "cleared",
    memoryRecordsCleared: memoryUpdate.meta?.changes ?? 0,
    memoryLinksDeleted,
    vectorRefsDeleted,
    r2ObjectsDeleted,
  });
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

app.post("/api/workspaces/:workspaceId/runs/:runId/retry", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "agent.run");
  const now = nowIso();
  const run = await c.env.DB.prepare(`
    SELECT id, agent_id, agent_version_id, trigger, metadata_json, input_summary
    FROM agent_runs
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, c.req.param("runId")).first<Record<string, string>>();
  if (!run) throw new HTTPException(404, { message: "Run not found" });

  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE agent_runs
      SET status = 'queued',
          error_message = NULL,
          cancelled_at = NULL,
          queued_at = ?,
          updated_at = ?
      WHERE workspace_id = ? AND id = ?
    `).bind(now, now, auth.workspaceId, c.req.param("runId")),
    c.env.DB.prepare(`
      INSERT INTO queue_jobs (id, workspace_id, queue_name, run_id, status, payload_json, created_at, updated_at)
      VALUES (?, ?, 'agent-runs', ?, 'queued', ?, ?, ?)
    `).bind(
      newId("qjob"),
      auth.workspaceId,
      c.req.param("runId"),
      JSON.stringify({ type: "run.execute", runId: c.req.param("runId"), workspaceId: auth.workspaceId }),
      now,
      now,
    ),
    audit(c.env.DB, auth, "run.retry", "agent_run", c.req.param("runId"), c.req.raw),
  ]);
  await c.env.AGENT_RUNS.send({ type: "run.execute", runId: c.req.param("runId"), workspaceId: auth.workspaceId });
  return c.json({ runId: c.req.param("runId"), status: "queued" });
});

app.post("/api/workspaces/:workspaceId/runs/:runId/replay", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "agent.run");
  const original = await c.env.DB.prepare(`
    SELECT *
    FROM agent_runs
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, c.req.param("runId")).first<Record<string, string>>();
  if (!original) throw new HTTPException(404, { message: "Run not found" });
  const metadata = parseJsonRecord(original.metadata_json);
  const input = typeof metadata.input === "object" && metadata.input && typeof (metadata.input as Record<string, unknown>).input === "string"
    ? String((metadata.input as Record<string, unknown>).input)
    : String(original.input_summary ?? "");
  const agentId = String(original.agent_id);
  const now = nowIso();
  const replayRunId = newId("run");
  const agent = await c.env.DB.prepare(`
    SELECT active_version_id
    FROM agents
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, agentId).first<{ active_version_id: string | null }>();
  if (!agent) throw new HTTPException(404, { message: "Agent not found" });

  await c.env.DB.batch([
    c.env.DB.prepare(`
      INSERT INTO agent_runs (
        id, workspace_id, agent_id, agent_version_id, trigger, status, input_summary, metadata_json,
        queued_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
    `).bind(
      replayRunId,
      auth.workspaceId,
      agentId,
      agent.active_version_id,
      String(original.trigger ?? "manual"),
      input.slice(0, 500),
      JSON.stringify({
        ...metadata,
        input: {
          ...(typeof metadata.input === "object" && metadata.input ? metadata.input as Record<string, unknown> : {}),
          input,
          metadata: {
            ...((typeof metadata.input === "object" && metadata.input && typeof (metadata.input as Record<string, unknown>).metadata === "object"
              ? (metadata.input as Record<string, unknown>).metadata as Record<string, unknown>
              : {})),
            replayedFrom: original.id,
          },
        },
      }),
      now,
      now,
      now,
    ),
    c.env.DB.prepare(`
      INSERT INTO queue_jobs (id, workspace_id, queue_name, run_id, status, payload_json, created_at, updated_at)
      VALUES (?, ?, 'agent-runs', ?, 'queued', ?, ?, ?)
    `).bind(
      newId("qjob"),
      auth.workspaceId,
      replayRunId,
      JSON.stringify({ type: "run.execute", runId: replayRunId, workspaceId: auth.workspaceId }),
      now,
      now,
    ),
    audit(c.env.DB, auth, "run.replay", "agent_run", c.req.param("runId"), c.req.raw),
  ]);
  await c.env.AGENT_RUNS.send({ type: "run.execute", runId: replayRunId, workspaceId: auth.workspaceId });
  return c.json({ runId: replayRunId, sourceRunId: c.req.param("runId"), status: "queued" }, 201);
});

app.get("/api/workspaces/:workspaceId/runs/:runId/trace", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "run.inspect");
  const run = await c.env.DB.prepare(`
    SELECT trace_r2_key
    FROM agent_runs
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, c.req.param("runId")).first<{ trace_r2_key: string | null }>();
  if (!run?.trace_r2_key) {
    throw new HTTPException(404, { message: "Trace not found" });
  }
  const object = await c.env.OBJECTS.get(run.trace_r2_key);
  if (!object) {
    throw new HTTPException(404, { message: "Trace artifact missing" });
  }
  return c.json({ trace: await object.json() });
});

app.get("/api/workspaces/:workspaceId/tasks", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "task.manage");
  const rows = await c.env.DB.prepare(`
    SELECT t.*, a.name AS agent_name
    FROM tasks t
    LEFT JOIN agents a ON a.id = t.agent_id
    WHERE t.workspace_id = ? AND t.deleted_at IS NULL
    ORDER BY t.created_at DESC
    LIMIT 200
  `).bind(auth.workspaceId).all<Record<string, unknown>>();
  return c.json({
    tasks: (rows.results ?? []).map((row) => ({
      ...row,
      payload: parseJsonRecord(row.payload_json),
    })),
  });
});

app.post("/api/workspaces/:workspaceId/tasks", zValidator("json", TaskInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "task.manage");
  const input = c.req.valid("json");
  if (input.deliveryMode === "agent" && !input.agentId) {
    throw new HTTPException(400, { message: "Agent-backed tasks require agentId" });
  }
  const dueAt = normalizeDateTime(input.dueAt);
  const now = nowIso();
  const taskId = newId("task");
  const status = dueAt <= now ? "queued" : "scheduled";
  const payload = {
    title: input.title,
    message: input.message,
    deliveryMode: input.deliveryMode,
    platform: input.platform,
    channelId: input.channelId ?? null,
    channelExternalId: input.channelExternalId ?? null,
    agentId: input.agentId ?? null,
    timezone: input.timezone,
    metadata: input.metadata,
  };

  await c.env.DB.prepare(`
    INSERT INTO tasks (
      id, workspace_id, agent_id, title, status, priority, due_at, payload_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    taskId,
    auth.workspaceId,
    input.agentId ?? null,
    input.title,
    status,
    input.priority,
    dueAt,
    JSON.stringify(payload),
    now,
    now,
  ).run();

  if (status === "queued") {
    try {
      await c.env.DB.prepare(`
        INSERT INTO queue_jobs (id, workspace_id, queue_name, run_id, status, payload_json, created_at, updated_at)
        VALUES (?, ?, 'agent-runs', ?, 'queued', ?, ?, ?)
      `).bind(
        newId("qjob"),
        auth.workspaceId,
        taskId,
        JSON.stringify({ type: "task.execute", taskId, workspaceId: auth.workspaceId }),
        now,
        now,
      ).run();
      await c.env.AGENT_RUNS.send({ type: "task.execute", workspaceId: auth.workspaceId, taskId });
    } catch (error) {
      await c.env.DB.prepare(`
        UPDATE tasks
        SET status = 'scheduled', updated_at = ?
        WHERE workspace_id = ? AND id = ?
      `).bind(nowIso(), auth.workspaceId, taskId).run();
      throw error;
    }
  }

  await c.env.DB.prepare(`
    INSERT INTO audit_logs (id, workspace_id, actor_id, action, target_type, target_id, ip, metadata_json, created_at)
    VALUES (?, ?, ?, 'task.create', 'task', ?, ?, ?, ?)
  `).bind(newId("audit"), auth.workspaceId, auth.userId, taskId, c.req.raw.headers.get("cf-connecting-ip"), JSON.stringify(payload), now).run();

  return c.json({ taskId, status }, 201);
});

app.get("/api/workspaces/:workspaceId/tasks/:taskId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "task.manage");
  const task = await c.env.DB.prepare(`
    SELECT t.*, a.name AS agent_name
    FROM tasks t
    LEFT JOIN agents a ON a.id = t.agent_id
    WHERE t.workspace_id = ? AND t.id = ? AND t.deleted_at IS NULL
  `).bind(auth.workspaceId, c.req.param("taskId")).first<Record<string, unknown>>();
  if (!task) throw new HTTPException(404, { message: "Task not found" });
  return c.json({ task: { ...task, payload: parseJsonRecord(task.payload_json) } });
});

app.patch("/api/workspaces/:workspaceId/tasks/:taskId", zValidator("json", TaskUpdateInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "task.manage");
  const input = c.req.valid("json");
  const task = await c.env.DB.prepare(`
    SELECT *
    FROM tasks
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, c.req.param("taskId")).first<Record<string, unknown>>();
  if (!task) throw new HTTPException(404, { message: "Task not found" });

  const payload = {
    ...parseJsonRecord(task.payload_json),
    ...(input.title ? { title: input.title } : {}),
    ...(input.message ? { message: input.message } : {}),
    ...(input.deliveryMode ? { deliveryMode: input.deliveryMode } : {}),
    ...(input.platform ? { platform: input.platform } : {}),
    ...(typeof input.channelId === "string" ? { channelId: input.channelId } : {}),
    ...(typeof input.channelExternalId === "string" ? { channelExternalId: input.channelExternalId } : {}),
    ...(typeof input.agentId === "string" ? { agentId: input.agentId } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };
  const dueAt = input.dueAt ? normalizeDateTime(input.dueAt) : String(task.due_at ?? nowIso());
  const status = input.status ?? String(task.status);
  const priority = input.priority ?? Number(task.priority ?? 100);
  const now = nowIso();

  await c.env.DB.prepare(`
    UPDATE tasks
    SET title = ?, status = ?, priority = ?, due_at = ?, agent_id = ?, payload_json = ?, updated_at = ?
    WHERE workspace_id = ? AND id = ?
  `).bind(
    input.title ?? String(task.title),
    status,
    priority,
    dueAt,
    input.agentId ?? task.agent_id ?? null,
    JSON.stringify(payload),
    now,
    auth.workspaceId,
    c.req.param("taskId"),
  ).run();
  return c.json({ taskId: c.req.param("taskId"), status });
});

app.post("/api/workspaces/:workspaceId/tasks/:taskId/cancel", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "task.manage");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE tasks
      SET status = 'cancelled', updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(now, auth.workspaceId, c.req.param("taskId")),
    audit(c.env.DB, auth, "task.cancel", "task", c.req.param("taskId"), c.req.raw),
  ]);
  return c.json({ taskId: c.req.param("taskId"), status: "cancelled" });
});

app.post("/api/workspaces/:workspaceId/tasks/:taskId/pause", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "task.manage");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE tasks
      SET status = 'paused', updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(now, auth.workspaceId, c.req.param("taskId")),
    audit(c.env.DB, auth, "task.pause", "task", c.req.param("taskId"), c.req.raw),
  ]);
  return c.json({ taskId: c.req.param("taskId"), status: "paused" });
});

app.post("/api/workspaces/:workspaceId/tasks/:taskId/resume", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "task.manage");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE tasks
      SET status = CASE WHEN due_at IS NOT NULL AND due_at <= ? THEN 'queued' ELSE 'scheduled' END,
          updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, c.req.param("taskId")),
    audit(c.env.DB, auth, "task.resume", "task", c.req.param("taskId"), c.req.raw),
  ]);
  return c.json({ taskId: c.req.param("taskId"), status: "resumed" });
});

app.post("/api/workspaces/:workspaceId/tasks/:taskId/snooze", zValidator("json", z.object({ dueAt: z.string().min(1) })), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "task.manage");
  const input = c.req.valid("json");
  const dueAt = normalizeDateTime(input.dueAt);
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE tasks
      SET status = 'scheduled', due_at = ?, updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(dueAt, now, auth.workspaceId, c.req.param("taskId")),
    audit(c.env.DB, auth, "task.snooze", "task", c.req.param("taskId"), c.req.raw),
  ]);
  return c.json({ taskId: c.req.param("taskId"), status: "scheduled", dueAt });
});

app.post("/api/workspaces/:workspaceId/tasks/:taskId/retry", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "task.manage");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE tasks
      SET status = CASE WHEN due_at IS NOT NULL AND due_at <= ? THEN 'queued' ELSE 'scheduled' END,
          retry_count = retry_count + 1,
          updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, c.req.param("taskId")),
    audit(c.env.DB, auth, "task.retry", "task", c.req.param("taskId"), c.req.raw),
  ]);
  const task = await c.env.DB.prepare("SELECT status FROM tasks WHERE workspace_id = ? AND id = ?").bind(auth.workspaceId, c.req.param("taskId")).first<{ status: string }>();
  if (task?.status === "queued") {
    await c.env.AGENT_RUNS.send({ type: "task.execute", workspaceId: auth.workspaceId, taskId: c.req.param("taskId") });
  }
  return c.json({ taskId: c.req.param("taskId"), status: task?.status ?? "scheduled" });
});

app.delete("/api/workspaces/:workspaceId/tasks/:taskId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "task.manage");
  await c.env.DB.batch([
    c.env.DB.prepare(`
      DELETE FROM tasks
      WHERE workspace_id = ? AND id = ?
    `).bind(auth.workspaceId, c.req.param("taskId")),
    c.env.DB.prepare(`
      DELETE FROM queue_jobs
      WHERE workspace_id = ? AND run_id = ?
    `).bind(auth.workspaceId, c.req.param("taskId")),
    audit(c.env.DB, auth, "task.delete", "task", c.req.param("taskId"), c.req.raw),
  ]);
  return c.json({ taskId: c.req.param("taskId"), status: "deleted" });
});

app.get("/api/workspaces/:workspaceId/queue/dead-letter", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "run.inspect");
  const rows = await c.env.DB.prepare(`
    SELECT *
    FROM queue_jobs
    WHERE workspace_id = ? AND status = 'dead-letter'
    ORDER BY updated_at DESC
    LIMIT 100
  `).bind(auth.workspaceId).all();
  return c.json({ queueJobs: rows.results ?? [] });
});

app.get("/api/workspaces/:workspaceId/schedules", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "schedule.manage");
  const rows = await c.env.DB.prepare(`
    SELECT s.*, a.name AS agent_name
    FROM schedules s
    LEFT JOIN agents a ON a.id = s.agent_id
    WHERE s.workspace_id = ? AND s.deleted_at IS NULL
    ORDER BY s.created_at DESC
    LIMIT 200
  `).bind(auth.workspaceId).all<Record<string, unknown>>();
  return c.json({
    schedules: (rows.results ?? []).map((row) => ({
      ...row,
      payload: parseJsonRecord(row.payload_json),
    })),
  });
});

app.post("/api/workspaces/:workspaceId/schedules", zValidator("json", ScheduleInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "schedule.manage");
  const input = c.req.valid("json");
  if (input.deliveryMode === "agent" && !input.agentId) {
    throw new HTTPException(400, { message: "Agent-backed schedules require agentId" });
  }
  const now = nowIso();
  const scheduleId = newId("sched");
  const nextRunAt = computeNextCronOccurrence(input.cron, input.timezone, now);
  if (!nextRunAt) throw new HTTPException(400, { message: "Invalid cron expression" });
  const payload = {
    name: input.name,
    message: input.message,
    deliveryMode: input.deliveryMode,
    platform: input.platform,
    channelId: input.channelId ?? null,
    channelExternalId: input.channelExternalId ?? null,
    agentId: input.agentId ?? null,
    timezone: input.timezone,
    metadata: input.metadata,
  };

  await c.env.DB.prepare(`
    INSERT INTO schedules (
      id, workspace_id, agent_id, name, cron, timezone, enabled, next_run_at, payload_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    scheduleId,
    auth.workspaceId,
    input.agentId,
    input.name,
    input.cron,
    input.timezone,
    input.enabled ? 1 : 0,
    nextRunAt,
    JSON.stringify(payload),
    now,
    now,
  ).run();

  await c.env.DB.prepare(`
    INSERT INTO audit_logs (id, workspace_id, actor_id, action, target_type, target_id, ip, metadata_json, created_at)
    VALUES (?, ?, ?, 'schedule.create', 'schedule', ?, ?, ?, ?)
  `).bind(newId("audit"), auth.workspaceId, auth.userId, scheduleId, c.req.raw.headers.get("cf-connecting-ip"), JSON.stringify(payload), now).run();

  return c.json({ scheduleId, nextRunAt }, 201);
});

app.get("/api/workspaces/:workspaceId/schedules/:scheduleId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "schedule.manage");
  const schedule = await c.env.DB.prepare(`
    SELECT s.*, a.name AS agent_name
    FROM schedules s
    LEFT JOIN agents a ON a.id = s.agent_id
    WHERE s.workspace_id = ? AND s.id = ? AND s.deleted_at IS NULL
  `).bind(auth.workspaceId, c.req.param("scheduleId")).first<Record<string, unknown>>();
  if (!schedule) throw new HTTPException(404, { message: "Schedule not found" });
  return c.json({ schedule: { ...schedule, payload: parseJsonRecord(schedule.payload_json) } });
});

app.patch("/api/workspaces/:workspaceId/schedules/:scheduleId", zValidator("json", ScheduleUpdateInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "schedule.manage");
  const input = c.req.valid("json");
  const schedule = await c.env.DB.prepare(`
    SELECT *
    FROM schedules
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, c.req.param("scheduleId")).first<Record<string, unknown>>();
  if (!schedule) throw new HTTPException(404, { message: "Schedule not found" });

  const payload = {
    ...parseJsonRecord(schedule.payload_json),
    ...(input.name ? { name: input.name } : {}),
    ...(input.message ? { message: input.message } : {}),
    ...(input.deliveryMode ? { deliveryMode: input.deliveryMode } : {}),
    ...(input.platform ? { platform: input.platform } : {}),
    ...(typeof input.channelId === "string" ? { channelId: input.channelId } : {}),
    ...(typeof input.channelExternalId === "string" ? { channelExternalId: input.channelExternalId } : {}),
    ...(typeof input.agentId === "string" ? { agentId: input.agentId } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };
  const cron = input.cron ?? String(schedule.cron);
  const timezone = input.timezone ?? String(schedule.timezone ?? "UTC");
  const nextRunAt = input.cron || input.timezone ? computeNextCronOccurrence(cron, timezone, nowIso()) : String(schedule.next_run_at ?? "");
  if ((input.cron || input.timezone) && !nextRunAt) {
    throw new HTTPException(400, { message: "Invalid cron expression" });
  }
  const enabled = typeof input.enabled === "boolean" ? (input.enabled ? 1 : 0) : Number(schedule.enabled ?? 1);
  const now = nowIso();

  await c.env.DB.prepare(`
    UPDATE schedules
    SET name = ?, cron = ?, timezone = ?, enabled = ?, next_run_at = ?, agent_id = ?, payload_json = ?, updated_at = ?
    WHERE workspace_id = ? AND id = ?
  `).bind(
    input.name ?? String(schedule.name),
    cron,
    timezone,
    enabled,
    nextRunAt || null,
    input.agentId ?? schedule.agent_id ?? null,
    JSON.stringify(payload),
    now,
    auth.workspaceId,
    c.req.param("scheduleId"),
  ).run();
  return c.json({ scheduleId: c.req.param("scheduleId"), nextRunAt });
});

app.post("/api/workspaces/:workspaceId/schedules/:scheduleId/pause", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "schedule.manage");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE schedules
      SET enabled = 0, updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(now, auth.workspaceId, c.req.param("scheduleId")),
    audit(c.env.DB, auth, "schedule.pause", "schedule", c.req.param("scheduleId"), c.req.raw),
  ]);
  return c.json({ scheduleId: c.req.param("scheduleId"), enabled: false });
});

app.post("/api/workspaces/:workspaceId/schedules/:scheduleId/resume", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "schedule.manage");
  const schedule = await c.env.DB.prepare("SELECT cron, timezone FROM schedules WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL")
    .bind(auth.workspaceId, c.req.param("scheduleId"))
    .first<{ cron: string; timezone: string }>();
  if (!schedule) throw new HTTPException(404, { message: "Schedule not found" });
  const now = nowIso();
  const nextRunAt = computeNextCronOccurrence(schedule.cron, schedule.timezone, now);
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE schedules
      SET enabled = 1, next_run_at = ?, updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(nextRunAt, now, auth.workspaceId, c.req.param("scheduleId")),
    audit(c.env.DB, auth, "schedule.resume", "schedule", c.req.param("scheduleId"), c.req.raw),
  ]);
  return c.json({ scheduleId: c.req.param("scheduleId"), enabled: true, nextRunAt });
});

app.delete("/api/workspaces/:workspaceId/schedules/:scheduleId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "schedule.manage");
  await c.env.DB.batch([
    c.env.DB.prepare(`
      DELETE FROM schedules
      WHERE workspace_id = ? AND id = ?
    `).bind(auth.workspaceId, c.req.param("scheduleId")),
    audit(c.env.DB, auth, "schedule.delete", "schedule", c.req.param("scheduleId"), c.req.raw),
  ]);
  return c.json({ scheduleId: c.req.param("scheduleId"), status: "deleted" });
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

const ToolUpdateInput = ToolInput.partial();

app.get("/api/workspaces/:workspaceId/tools", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "tool.manage");
  const rows = await c.env.DB.prepare(`
    SELECT id, slug, name, type, config_json, permissions_json, created_at, updated_at
    FROM tools
    WHERE workspace_id = ? AND deleted_at IS NULL
    ORDER BY updated_at DESC
    LIMIT 100
  `).bind(auth.workspaceId).all();
  return c.json({
    tools: (rows.results ?? []).map(row => ({
      ...row,
      config: parseJsonRecord(row.config_json),
      permissions: parseJsonArray(row.permissions_json)
    }))
  });
});

app.post("/api/workspaces/:workspaceId/tools", zValidator("json", ToolInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "tool.manage");
  const input = c.req.valid("json");
  const now = nowIso();
  const toolId = newId("tool");

  await c.env.DB.batch([
    c.env.DB.prepare(`
      INSERT INTO tools (id, workspace_id, slug, name, type, config_json, permissions_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      toolId,
      auth.workspaceId,
      input.slug,
      input.name,
      input.type,
      JSON.stringify(input.config),
      JSON.stringify(input.permissions),
      now,
      now
    ),
    audit(c.env.DB, auth, "tool.create", "tool", toolId, c.req.raw)
  ]);

  return c.json({ toolId, status: "active" }, 201);
});

app.get("/api/workspaces/:workspaceId/tools/:toolId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "tool.manage");
  const tool = await c.env.DB.prepare(`
    SELECT id, slug, name, type, config_json, permissions_json, created_at, updated_at, archived_at, deleted_at
    FROM tools
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, c.req.param("toolId")).first<Record<string, string>>();
  if (!tool) throw new HTTPException(404, { message: "Tool not found" });
  return c.json({
    tool: {
      ...tool,
      config: parseJsonRecord(tool.config_json),
      permissions: parseJsonArray(tool.permissions_json)
    }
  });
});

app.patch("/api/workspaces/:workspaceId/tools/:toolId", zValidator("json", ToolUpdateInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "tool.manage");
  const input = c.req.valid("json");
  const now = nowIso();
  const existing = await c.env.DB.prepare("SELECT id FROM tools WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL")
    .bind(auth.workspaceId, c.req.param("toolId"))
    .first();
  if (!existing) throw new HTTPException(404, { message: "Tool not found" });

  await c.env.DB.prepare(`
    UPDATE tools
    SET name = COALESCE(?, name),
        slug = COALESCE(?, slug),
        type = COALESCE(?, type),
        config_json = COALESCE(?, config_json),
        permissions_json = COALESCE(?, permissions_json),
        updated_at = ?
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(
    input.name ?? null,
    input.slug ?? null,
    input.type ?? null,
    input.config ? JSON.stringify(input.config) : null,
    input.permissions ? JSON.stringify(input.permissions) : null,
    now,
    auth.workspaceId,
    c.req.param("toolId")
  ).run();

  await audit(c.env.DB, auth, "tool.update", "tool", c.req.param("toolId"), c.req.raw).run();
  return c.json({ toolId: c.req.param("toolId"), status: "updated" });
});

app.delete("/api/workspaces/:workspaceId/tools/:toolId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "tool.manage");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE tools
      SET deleted_at = ?, updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, c.req.param("toolId")),
    c.env.DB.prepare(`
      UPDATE agent_tools
      SET deleted_at = ?, updated_at = ?
      WHERE workspace_id = ? AND tool_id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, c.req.param("toolId")),
    audit(c.env.DB, auth, "tool.delete", "tool", c.req.param("toolId"), c.req.raw)
  ]);
  return c.json({ toolId: c.req.param("toolId"), status: "deleted" });
});

app.get("/api/workspaces/:workspaceId/agents/:agentId/tools", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "tool.manage");
  const rows = await c.env.DB.prepare(`
    SELECT
      at.id AS binding_id,
      at.enabled,
      at.permissions_json AS binding_permissions_json,
      at.created_at AS binding_created_at,
      at.updated_at AS binding_updated_at,
      t.id AS tool_id,
      t.slug,
      t.name,
      t.type,
      t.config_json,
      t.permissions_json
    FROM agent_tools at
    JOIN tools t ON t.id = at.tool_id
    WHERE at.workspace_id = ? AND at.agent_id = ? AND at.deleted_at IS NULL AND t.deleted_at IS NULL
    ORDER BY t.updated_at DESC
    LIMIT 100
  `).bind(auth.workspaceId, c.req.param("agentId")).all();
  return c.json({
    agentTools: (rows.results ?? []).map(row => ({
      ...row,
      config: parseJsonRecord(row.config_json),
      toolPermissions: parseJsonArray(row.permissions_json),
      bindingPermissions: parseJsonArray(row.binding_permissions_json)
    }))
  });
});

app.post("/api/workspaces/:workspaceId/agents/:agentId/tools", zValidator("json", ToolBindingInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "tool.manage");
  const input = c.req.valid("json");
  const now = nowIso();
  const existingTool = await c.env.DB.prepare("SELECT id FROM tools WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL")
    .bind(auth.workspaceId, input.toolId)
    .first();
  if (!existingTool) throw new HTTPException(404, { message: "Tool not found" });

  await c.env.DB.prepare(`
    INSERT INTO agent_tools (
      id, workspace_id, agent_id, tool_id, enabled, permissions_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(agent_id, tool_id) DO UPDATE SET
      enabled = excluded.enabled,
      permissions_json = excluded.permissions_json,
      updated_at = excluded.updated_at,
      deleted_at = NULL,
      archived_at = NULL
  `).bind(
    newId("agenttool"),
    auth.workspaceId,
    c.req.param("agentId"),
    input.toolId,
    input.enabled ? 1 : 0,
    JSON.stringify(input.permissions),
    now,
    now
  ).run();

  await audit(c.env.DB, auth, "tool.bind", "agent_tool", `${c.req.param("agentId")}:${input.toolId}`, c.req.raw).run();
  return c.json({ agentId: c.req.param("agentId"), toolId: input.toolId, enabled: input.enabled });
});

app.delete("/api/workspaces/:workspaceId/agents/:agentId/tools/:toolId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "tool.manage");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE agent_tools
      SET deleted_at = ?, updated_at = ?
      WHERE workspace_id = ? AND agent_id = ? AND tool_id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, c.req.param("agentId"), c.req.param("toolId")),
    audit(c.env.DB, auth, "tool.unbind", "agent_tool", `${c.req.param("agentId")}:${c.req.param("toolId")}`, c.req.raw)
  ]);
  return c.json({ agentId: c.req.param("agentId"), toolId: c.req.param("toolId"), status: "unbound" });
});

app.get("/api/workspaces/:workspaceId/knowledge-sources", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "memory.manage");
  const rows = await c.env.DB.prepare(`
    SELECT
      ks.id,
      ks.provider,
      ks.type,
      ks.display_name,
      ks.status,
      ks.visibility,
      ks.source_url,
      ks.file_name,
      ks.mime_type,
      ks.ai_search_instance_id,
      ks.sync_status,
      ks.last_synced_at,
      ks.last_indexed_at,
      ks.created_at,
      ks.updated_at,
      kb.agent_id,
      kb.user_id,
      kb.enabled,
      a.name AS agent_name,
      (
        SELECT COUNT(*)
        FROM knowledge_documents kd
        WHERE kd.source_id = ks.id AND kd.deleted_at IS NULL
      ) AS document_count
    FROM knowledge_sources ks
    JOIN knowledge_bindings kb ON kb.source_id = ks.id
    LEFT JOIN agents a ON a.id = kb.agent_id
    WHERE ks.workspace_id = ? AND ks.deleted_at IS NULL AND kb.deleted_at IS NULL
    ORDER BY ks.updated_at DESC
    LIMIT 100
  `).bind(auth.workspaceId).all<Record<string, unknown>>();
  return c.json({ knowledgeSources: rows.results ?? [] });
});

app.get("/api/workspaces/:workspaceId/knowledge-sources/:sourceId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "memory.manage");
  const source = await c.env.DB.prepare(`
    SELECT
      ks.*,
      kb.agent_id,
      kb.user_id,
      kb.enabled,
      a.name AS agent_name
    FROM knowledge_sources ks
    JOIN knowledge_bindings kb ON kb.source_id = ks.id
    LEFT JOIN agents a ON a.id = kb.agent_id
    WHERE ks.workspace_id = ? AND ks.id = ? AND ks.deleted_at IS NULL AND kb.deleted_at IS NULL
    LIMIT 1
  `).bind(auth.workspaceId, c.req.param("sourceId")).first<Record<string, unknown>>();
  if (!source) throw new HTTPException(404, { message: "Knowledge source not found" });

  const documents = await c.env.DB.prepare(`
    SELECT id, remote_item_id, key, title, status, chunk_count, metadata_json, last_seen_at, created_at, updated_at
    FROM knowledge_documents
    WHERE workspace_id = ? AND source_id = ? AND deleted_at IS NULL
    ORDER BY updated_at DESC
    LIMIT 100
  `).bind(auth.workspaceId, c.req.param("sourceId")).all<Record<string, unknown>>();

  return c.json({
    knowledgeSource: {
      ...source,
      config: parseJsonRecord(source.config_json),
    },
    documents: (documents.results ?? []).map((row) => ({
      ...row,
      metadata: parseJsonRecord(row.metadata_json),
    })),
  });
});

app.post("/api/workspaces/:workspaceId/knowledge-sources", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "memory.manage");
  const { input, file } = await parseKnowledgeSourceCreateRequest(c);
  const now = nowIso();
  const sourceId = newId("ksrc");
  const bindingId = newId("kbind");
  const userId = input.visibility === "user_private" ? auth.userId : null;
  const instanceId = sourceId.toLowerCase();

  const agent = await c.env.DB.prepare(`
    SELECT id
    FROM agents
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    LIMIT 1
  `).bind(auth.workspaceId, input.agentId).first<{ id: string }>();
  if (!agent) throw new HTTPException(404, { message: "Agent not found" });

  let sourceUrl: string | null = null;
  let fileName: string | null = input.fileName ?? null;
  let mimeType: string | null = input.mimeType ?? null;
  let fileR2Key: string | null = null;
  let syncStatus = "pending";
  let lastIndexedAt: string | null = null;

  const instance = await c.env.AI_SEARCH.create(buildAiSearchConfig(instanceId, input));
  if (input.type === "website") {
    sourceUrl = input.websiteUrl ?? null;
    await instance.jobs.create({
      description: `Initial sync for ${input.displayName}`,
    });
    syncStatus = "syncing";
  } else {
    if (!file) throw new HTTPException(400, { message: "A file is required for upload sources" });
    fileName = file.name;
    mimeType = file.type || mimeType;
    fileR2Key = knowledgeFileKey(auth.workspaceId, sourceId, file.name);
    const uploadContent = await file.arrayBuffer();
    await c.env.OBJECTS.put(fileR2Key, uploadContent, {
      httpMetadata: mimeType ? { contentType: mimeType } : undefined,
    });
    const item = await instance.items.uploadAndPoll(file.name, bufferToStream(uploadContent), {
      metadata: buildKnowledgeItemMetadata(auth.workspaceId, input.agentId, sourceId, input.visibility, userId),
    });
    syncStatus = item.status ?? "completed";
    lastIndexedAt = item.status === "completed" ? now : null;
  }

  await c.env.DB.batch([
    c.env.DB.prepare(`
      INSERT INTO knowledge_sources (
        id, workspace_id, provider, type, display_name, status, visibility, source_url, file_name, mime_type,
        file_r2_key, ai_search_instance_id, config_json, sync_status, last_synced_at, last_indexed_at,
        created_by, created_at, updated_at
      ) VALUES (?, ?, 'cloudflare-ai-search', ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      sourceId,
      auth.workspaceId,
      input.type,
      input.displayName,
      input.visibility,
      sourceUrl,
      fileName,
      mimeType,
      fileR2Key,
      instanceId,
      JSON.stringify(input.metadata ?? {}),
      syncStatus,
      now,
      lastIndexedAt,
      auth.userId,
      now,
      now,
    ),
    c.env.DB.prepare(`
      INSERT INTO knowledge_bindings (
        id, workspace_id, source_id, agent_id, user_id, visibility, enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).bind(
      bindingId,
      auth.workspaceId,
      sourceId,
      input.agentId,
      userId,
      input.visibility,
      now,
      now,
    ),
    audit(c.env.DB, auth, "knowledge.create", "knowledge_source", sourceId, c.req.raw),
  ]);

  try {
    await syncKnowledgeDocumentsFromInstance(c.env.DB, auth.workspaceId, sourceId, instance);
  } catch (error) {
    log("warn", "knowledge.document_sync_failed", {
      workspaceId: auth.workspaceId,
      sourceId,
      message: error instanceof Error ? error.message : String(error),
    });
  }

  return c.json({
    knowledgeSourceId: sourceId,
    bindingId,
    status: "created",
  }, 201);
});

app.post("/api/workspaces/:workspaceId/knowledge-sources/:sourceId/sync", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "memory.manage");
  const source = await loadKnowledgeSource(c.env.DB, auth.workspaceId, c.req.param("sourceId"));
  if (!source) throw new HTTPException(404, { message: "Knowledge source not found" });

  const instance = c.env.AI_SEARCH.get(String(source.ai_search_instance_id));
  const now = nowIso();
  let syncStatus = "syncing";
  let lastIndexedAt: string | null = null;

  if (source.type === "website") {
    await instance.jobs.create({
      description: `Manual sync for ${source.display_name}`,
    });
  } else {
    const fileR2Key = typeof source.file_r2_key === "string" ? source.file_r2_key : "";
    const fileName = typeof source.file_name === "string" ? source.file_name : "knowledge-upload";
    if (!fileR2Key) throw new HTTPException(400, { message: "Knowledge source is missing its uploaded file reference" });
    const object = await c.env.OBJECTS.get(fileR2Key);
    if (!object) throw new HTTPException(404, { message: "Original uploaded file is missing from R2" });
    const upload = await instance.items.uploadAndPoll(fileName, bufferToStream(await object.arrayBuffer()), {
      metadata: buildKnowledgeItemMetadata(
        auth.workspaceId,
        String(source.agent_id),
        c.req.param("sourceId"),
        String(source.visibility) === "user_private" ? "user_private" : "agent_shared",
        typeof source.user_id === "string" ? source.user_id : null,
      ),
    });
    syncStatus = upload.status ?? "completed";
    lastIndexedAt = upload.status === "completed" ? now : null;
  }

  try {
    await syncKnowledgeDocumentsFromInstance(c.env.DB, auth.workspaceId, c.req.param("sourceId"), instance);
  } catch (error) {
    log("warn", "knowledge.document_sync_failed", {
      workspaceId: auth.workspaceId,
      sourceId: c.req.param("sourceId"),
      message: error instanceof Error ? error.message : String(error),
    });
  }
  await c.env.DB.prepare(`
    UPDATE knowledge_sources
    SET sync_status = ?, last_synced_at = ?, last_indexed_at = COALESCE(?, last_indexed_at), updated_at = ?
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(syncStatus, now, lastIndexedAt, now, auth.workspaceId, c.req.param("sourceId")).run();
  await audit(c.env.DB, auth, "knowledge.sync", "knowledge_source", c.req.param("sourceId"), c.req.raw).run();

  return c.json({ sourceId: c.req.param("sourceId"), status: syncStatus });
});

app.delete("/api/workspaces/:workspaceId/knowledge-sources/:sourceId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "memory.manage");
  const source = await loadKnowledgeSource(c.env.DB, auth.workspaceId, c.req.param("sourceId"));
  if (!source) throw new HTTPException(404, { message: "Knowledge source not found" });
  const now = nowIso();

  try {
    await c.env.AI_SEARCH.delete(String(source.ai_search_instance_id));
  } catch {
    // Best effort. The local source record is still the source of truth for admin visibility.
  }

  if (typeof source.file_r2_key === "string" && source.file_r2_key) {
    await c.env.OBJECTS.delete(source.file_r2_key);
  }

  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE knowledge_sources
      SET deleted_at = ?, updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, c.req.param("sourceId")),
    c.env.DB.prepare(`
      UPDATE knowledge_bindings
      SET deleted_at = ?, updated_at = ?
      WHERE workspace_id = ? AND source_id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, c.req.param("sourceId")),
    c.env.DB.prepare(`
      UPDATE knowledge_documents
      SET deleted_at = ?, updated_at = ?
      WHERE workspace_id = ? AND source_id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, c.req.param("sourceId")),
    audit(c.env.DB, auth, "knowledge.delete", "knowledge_source", c.req.param("sourceId"), c.req.raw),
  ]);

  return c.json({ sourceId: c.req.param("sourceId"), status: "deleted" });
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
  await decideApproval(c.env, auth, c.req.param("approvalId"), "approved", c.req.raw);
  return c.json({ approvalId: c.req.param("approvalId"), status: "approved" });
});

app.post("/api/workspaces/:workspaceId/approvals/:approvalId/deny", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "approval.write");
  await decideApproval(c.env, auth, c.req.param("approvalId"), "denied", c.req.raw);
  return c.json({ approvalId: c.req.param("approvalId"), status: "denied" });
});

app.get("/api/workspaces/:workspaceId/messaging/config", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "integration.manage");
  const [accounts, channels, bindings] = await Promise.all([
    c.env.DB.prepare(`
      SELECT id, workspace_id, platform, display_name, external_account_id, status, secret_ref, config_json, created_at, updated_at
      FROM messaging_accounts
      WHERE workspace_id = ? AND deleted_at IS NULL
      ORDER BY created_at DESC
    `).bind(auth.workspaceId).all<Record<string, unknown>>(),
    c.env.DB.prepare(`
      SELECT id, workspace_id, account_id, platform, external_channel_id, name, permissions_json, created_at, updated_at
      FROM messaging_channels
      WHERE workspace_id = ? AND deleted_at IS NULL
      ORDER BY created_at DESC
    `).bind(auth.workspaceId).all<Record<string, unknown>>(),
    c.env.DB.prepare(`
      SELECT b.id, b.workspace_id, b.account_id, b.channel_id, b.agent_id, b.platform, b.external_channel_id,
             b.external_thread_id, b.enabled, b.permissions_json, b.created_at, b.updated_at,
             a.name AS agent_name, mc.name AS channel_name
      FROM inbound_bindings b
      LEFT JOIN agents a ON a.id = b.agent_id
      LEFT JOIN messaging_channels mc ON mc.id = b.channel_id
      WHERE b.workspace_id = ? AND b.deleted_at IS NULL
      ORDER BY b.created_at DESC
    `).bind(auth.workspaceId).all<Record<string, unknown>>(),
  ]);
  return c.json({
    accounts: (accounts.results ?? []).map(row => ({
      ...row,
      config: parseJsonRecord(row.config_json),
    })),
    channels: (channels.results ?? []).map(row => ({
      ...row,
      permissions: parseJsonArray(row.permissions_json),
    })),
    bindings: (bindings.results ?? []).map(row => ({
      ...row,
      permissions: parseJsonArray(row.permissions_json),
    })),
  });
});

app.post("/api/workspaces/:workspaceId/messaging/accounts", zValidator("json", MessagingAccountInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "integration.manage");
  const input = c.req.valid("json");
  const now = nowIso();
  const accountId = newId("msgacct");
  await c.env.DB.batch([
    c.env.DB.prepare(`
      INSERT INTO messaging_accounts (
        id, workspace_id, platform, display_name, external_account_id, status, secret_ref, config_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'active', 'SMSGATE', ?, ?, ?)
    `).bind(
      accountId,
      auth.workspaceId,
      input.platform,
      input.displayName,
      input.deviceId,
      JSON.stringify({
        deviceId: input.deviceId,
        simNumber: input.simNumber ?? null,
      }),
      now,
      now,
    ),
    audit(c.env.DB, auth, "messaging.account.create", "messaging_account", accountId, c.req.raw),
  ]);
  return c.json({ accountId, status: "created" }, 201);
});

app.delete("/api/workspaces/:workspaceId/messaging/accounts/:accountId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "integration.manage");
  const accountId = c.req.param("accountId");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE inbound_bindings
      SET deleted_at = COALESCE(deleted_at, ?), updated_at = ?
      WHERE workspace_id = ? AND account_id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, accountId),
    c.env.DB.prepare(`
      UPDATE messaging_channels
      SET deleted_at = COALESCE(deleted_at, ?), updated_at = ?
      WHERE workspace_id = ? AND account_id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, accountId),
    c.env.DB.prepare(`
      UPDATE messaging_accounts
      SET deleted_at = COALESCE(deleted_at, ?), updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, accountId),
    audit(c.env.DB, auth, "messaging.account.delete", "messaging_account", accountId, c.req.raw),
  ]);
  return c.json({ accountId, status: "deleted" });
});

app.post("/api/workspaces/:workspaceId/messaging/channels", zValidator("json", MessagingChannelInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "integration.manage");
  const input = c.req.valid("json");
  const now = nowIso();
  const account = await c.env.DB.prepare(`
    SELECT id
    FROM messaging_accounts
    WHERE workspace_id = ? AND id = ? AND platform = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, input.accountId, input.platform).first<{ id: string }>();
  if (!account) {
    throw new HTTPException(404, { message: "Messaging account not found" });
  }
  const channelId = newId("msgchan");
  await c.env.DB.batch([
    c.env.DB.prepare(`
      INSERT INTO messaging_channels (
        id, workspace_id, account_id, platform, external_channel_id, name, permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, '["agent.run"]', ?, ?)
    `).bind(
      channelId,
      auth.workspaceId,
      input.accountId,
      input.platform,
      normalizePlatformExternalChannelId(input.platform, input.externalChannelId),
      input.name,
      now,
      now,
    ),
    audit(c.env.DB, auth, "messaging.channel.create", "messaging_channel", channelId, c.req.raw),
  ]);
  return c.json({ channelId, status: "created" }, 201);
});

app.delete("/api/workspaces/:workspaceId/messaging/channels/:channelId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "integration.manage");
  const channelId = c.req.param("channelId");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE inbound_bindings
      SET deleted_at = COALESCE(deleted_at, ?), updated_at = ?
      WHERE workspace_id = ? AND channel_id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, channelId),
    c.env.DB.prepare(`
      UPDATE messaging_channels
      SET deleted_at = COALESCE(deleted_at, ?), updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, channelId),
    audit(c.env.DB, auth, "messaging.channel.delete", "messaging_channel", channelId, c.req.raw),
  ]);
  return c.json({ channelId, status: "deleted" });
});

app.post("/api/workspaces/:workspaceId/messaging/bindings", zValidator("json", InboundBindingInput), async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "integration.manage");
  const input = c.req.valid("json");
  const now = nowIso();
  const [account, channel, agent] = await Promise.all([
    c.env.DB.prepare(`
      SELECT id
      FROM messaging_accounts
      WHERE workspace_id = ? AND id = ? AND platform = ? AND deleted_at IS NULL
    `).bind(auth.workspaceId, input.accountId, input.platform).first<{ id: string }>(),
    c.env.DB.prepare(`
      SELECT id
      FROM messaging_channels
      WHERE workspace_id = ? AND id = ? AND account_id = ? AND platform = ? AND deleted_at IS NULL
    `).bind(auth.workspaceId, input.channelId, input.accountId, input.platform).first<{ id: string }>(),
    c.env.DB.prepare(`
      SELECT id
      FROM agents
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(auth.workspaceId, input.agentId).first<{ id: string }>(),
  ]);
  if (!account) throw new HTTPException(404, { message: "Messaging account not found" });
  if (!channel) throw new HTTPException(404, { message: "Messaging channel not found" });
  if (!agent) throw new HTTPException(404, { message: "Agent not found" });

  const bindingId = newId("msgbind");
  await c.env.DB.batch([
    c.env.DB.prepare(`
      INSERT INTO inbound_bindings (
        id, workspace_id, account_id, channel_id, agent_id, platform, external_channel_id,
        external_thread_id, enabled, permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 1, '["agent.run"]', ?, ?)
    `).bind(
      bindingId,
      auth.workspaceId,
      input.accountId,
      input.channelId,
      input.agentId,
      input.platform,
      normalizePlatformExternalChannelId(input.platform, input.externalChannelId),
      now,
      now,
    ),
    audit(c.env.DB, auth, "messaging.binding.create", "inbound_binding", bindingId, c.req.raw),
  ]);
  return c.json({ bindingId, status: "created" }, 201);
});

app.delete("/api/workspaces/:workspaceId/messaging/bindings/:bindingId", async c => {
  const auth = requireWorkspace(c);
  requirePermission(auth, "integration.manage");
  const bindingId = c.req.param("bindingId");
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`
      UPDATE inbound_bindings
      SET deleted_at = COALESCE(deleted_at, ?), updated_at = ?
      WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
    `).bind(now, now, auth.workspaceId, bindingId),
    audit(c.env.DB, auth, "messaging.binding.delete", "inbound_binding", bindingId, c.req.raw),
  ]);
  return c.json({ bindingId, status: "deleted" });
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
  const binding = await resolveInboundBinding(
    c.env.DB,
    "telegram",
    inbound.channelExternalId,
  );

  if (!binding) {
    log("warn", "telegram.unbound_chat", { chatId: inbound.channelExternalId });
    await maybeSendUnboundChatHelp(adapter, inbound.channelExternalId);
    return c.json({ ok: true, ignored: "unbound_chat" });
  }

  await persistInboundMessage(c.env, inbound, binding);

  return c.json({ ok: true });
});

app.post("/api/integrations/sms/webhook", async c => {
  const rawBody = await c.req.raw.clone().text();
  const verified = await verifySmsGateSignature(
    c.req.raw,
    rawBody,
    c.env.SMSGATE_WEBHOOK_SIGNING_KEY,
  );
  if (!verified) {
    throw new HTTPException(401, { message: "Invalid SMSGate webhook signature" });
  }

  const adapter = new SmsAdapter();
  const inbound = await adapter.normalizeInbound({
    async json<T = unknown>(): Promise<T> {
      return JSON.parse(rawBody) as T;
    },
  });
  const binding = await resolveInboundBinding(
    c.env.DB,
    "sms",
    inbound.channelExternalId,
  );
  if (!binding) {
    log("warn", "sms.unbound_sender", { sender: inbound.channelExternalId });
    return c.json({ ok: true, ignored: "unbound_sender" });
  }

  await persistInboundMessage(c.env, inbound, binding);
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

async function resolveInboundBinding(
  db: D1Database,
  platform: "telegram" | "sms",
  externalChannelId: string,
): Promise<Record<string, string> | null> {
  const normalizedExternalChannelId = normalizePlatformExternalChannelId(
    platform,
    externalChannelId,
  );
  const genericBinding = await db.prepare(`
    SELECT b.workspace_id, b.agent_id, b.channel_id, b.account_id
    FROM inbound_bindings b
    JOIN messaging_channels mc ON mc.id = b.channel_id
    WHERE b.platform = ? AND b.external_channel_id = ? AND b.enabled = 1 AND b.deleted_at IS NULL
      AND mc.deleted_at IS NULL
    LIMIT 1
  `).bind(platform, normalizedExternalChannelId).first<Record<string, string>>();
  if (genericBinding) return genericBinding;
  if (platform !== "telegram") return null;

  return db.prepare(`
    SELECT tb.workspace_id, tb.agent_id, mc.id AS channel_id, tb.account_id
    FROM telegram_bindings tb
    JOIN messaging_channels mc ON mc.id = tb.channel_id
    WHERE tb.chat_id = ? AND tb.enabled = 1 AND tb.deleted_at IS NULL
      AND mc.deleted_at IS NULL
    LIMIT 1
  `).bind(externalChannelId).first<Record<string, string>>();
}

async function persistInboundMessage(
  env: Env,
  inbound: {
    platform: string;
    externalMessageId: string;
    senderExternalId: string;
    channelExternalId: string;
    text: string;
    raw: unknown;
  },
  binding: Record<string, string>,
): Promise<void> {
  const messageId = newId("msg");
  const now = nowIso();
  const rawKey = `workspaces/${binding.workspace_id}/messages/${binding.channel_id}/${messageId}/raw.json`;
  await env.OBJECTS.put(rawKey, JSON.stringify(inbound.raw), {
    httpMetadata: { contentType: "application/json" },
  });
  await env.DB.prepare(`
    INSERT OR IGNORE INTO messages (
      id, workspace_id, platform, channel_id, direction, external_message_id, sender_external_id,
      summary, raw_r2_key, idempotency_key, created_at
    ) VALUES (?, ?, ?, ?, 'inbound', ?, ?, ?, ?, ?, ?)
  `).bind(
    messageId,
    binding.workspace_id,
    inbound.platform,
    binding.channel_id,
    inbound.externalMessageId,
    inbound.senderExternalId,
    inbound.text.slice(0, 500),
    rawKey,
    `${inbound.platform}:${inbound.externalMessageId}`,
    now,
  ).run();

  const payload = {
    type: "inbound.message",
    platform: inbound.platform,
    workspaceId: binding.workspace_id,
    agentId: binding.agent_id,
    channelId: binding.channel_id,
    messageId,
    text: inbound.text,
    channelExternalId: inbound.channelExternalId,
  };
  await env.WEBHOOK_EVENTS.send(payload);
  await env.DB.prepare(`
    INSERT INTO queue_jobs (id, workspace_id, queue_name, run_id, status, payload_json, created_at, updated_at)
    VALUES (?, ?, 'webhook-events', NULL, 'queued', ?, ?, ?)
  `).bind(
    newId("qjob"),
    binding.workspace_id,
    JSON.stringify(payload),
    now,
    now,
  ).run();
}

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
        .bind(newId("member"), workspaceId, userId, roleId, now, now),
      db.prepare(`
        INSERT OR IGNORE INTO system_settings (id, workspace_id, key, value_json, created_at, updated_at)
        VALUES (?, ?, 'runtime_policy', ?, ?, ?)
      `).bind(
        newId("setting"),
        workspaceId,
        JSON.stringify({
          maxRuntimeMs: 15 * 60 * 1000,
          maxSpendUsd: 5,
          allowedTools: [],
          allowedDomains: [],
          allowedSkills: [],
          lockTtlMs: 30 * 60 * 1000,
        }),
        now,
        now,
      )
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
  const allowedTables = new Set(["agents", "agent_runs", "skills", "messages", "approvals", "tasks", "schedules"]);
  if (!allowedTables.has(table)) throw new Error("Invalid count table");
  const row = await db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE workspace_id = ? AND ${where}`).bind(workspaceId).first<{ count: number }>();
  return row?.count ?? 0;
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function parseJsonArray(value: unknown): string[] {
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

async function parseKnowledgeSourceCreateRequest(c: Context<Bindings>): Promise<{
  input: z.infer<typeof KnowledgeSourceInput>;
  file?: File;
}> {
  const contentType = c.req.header("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await c.req.raw.clone().formData();
    const fileValue = form.get("file");
    const file = fileValue instanceof File && fileValue.size > 0 ? fileValue : undefined;
    const input = KnowledgeSourceInput.parse({
      agentId: String(form.get("agentId") ?? "").trim(),
      type: String(form.get("type") ?? "").trim(),
      displayName: String(form.get("displayName") ?? "").trim(),
      visibility: String(form.get("visibility") ?? "").trim(),
      websiteUrl: String(form.get("websiteUrl") ?? "").trim() || undefined,
      fileName: file?.name,
      mimeType: file?.type || undefined,
      userScope: String(form.get("userScope") ?? "").trim() || undefined,
      metadata: parseJsonRecord(String(form.get("metadata") ?? "{}")),
    });
    validateKnowledgeInput(input, Boolean(file));
    return { input, file };
  }

  const body = await c.req.json<unknown>();
  const input = KnowledgeSourceInput.parse(body);
  validateKnowledgeInput(input, false);
  return { input };
}

function validateKnowledgeInput(
  input: z.infer<typeof KnowledgeSourceInput>,
  hasFile: boolean,
): void {
  if (input.visibility === "user_private" && input.userScope !== "self") {
    throw new HTTPException(400, {
      message: "Private knowledge must use userScope=self in this build",
    });
  }
  if (input.type === "website" && !input.websiteUrl) {
    throw new HTTPException(400, { message: "websiteUrl is required for website knowledge sources" });
  }
  if (input.type === "r2-upload" && !hasFile) {
    throw new HTTPException(400, { message: "A file upload is required for r2-upload knowledge sources" });
  }
}

function buildAiSearchConfig(
  instanceId: string,
  input: z.infer<typeof KnowledgeSourceInput>,
): AiSearchConfig {
  return {
    id: instanceId,
    ...(input.type === "website"
      ? {
          type: "web-crawler",
          source: input.websiteUrl,
        }
      : {}),
    index_method: {
      vector: true,
      keyword: true,
    },
    chunk: true,
    score_threshold: 0.35,
    max_num_results: 8,
  };
}

function buildKnowledgeItemMetadata(
  workspaceId: string,
  agentId: string,
  sourceId: string,
  visibility: "agent_shared" | "user_private",
  userId: string | null,
): Record<string, unknown> {
  return {
    workspace_id: workspaceId,
    agent_id: agentId,
    knowledge_source_id: sourceId,
    visibility,
    ...(userId ? { user_id: userId } : {}),
  };
}

function knowledgeFileKey(workspaceId: string, sourceId: string, fileName: string): string {
  const sanitizedName = fileName.replace(/[^a-zA-Z0-9._-]+/g, "_");
  return `workspaces/${workspaceId}/knowledge/${sourceId}/${sanitizedName}`;
}

function bufferToStream(buffer: ArrayBuffer): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(buffer));
      controller.close();
    },
  });
}

async function loadKnowledgeSource(
  db: D1Database,
  workspaceId: string,
  sourceId: string,
): Promise<Record<string, unknown> | null> {
  return db.prepare(`
    SELECT ks.*, kb.agent_id, kb.user_id, kb.visibility AS binding_visibility
    FROM knowledge_sources ks
    JOIN knowledge_bindings kb ON kb.source_id = ks.id
    WHERE ks.workspace_id = ? AND ks.id = ? AND ks.deleted_at IS NULL AND kb.deleted_at IS NULL
    LIMIT 1
  `).bind(workspaceId, sourceId).first<Record<string, unknown>>();
}

async function syncKnowledgeDocumentsFromInstance(
  db: D1Database,
  workspaceId: string,
  sourceId: string,
  instance: AiSearchInstance,
): Promise<void> {
  const items = await instance.items.list({ per_page: 100 });
  const now = nowIso();
  for (const item of items.result ?? []) {
    await db.prepare(`
      INSERT INTO knowledge_documents (
        id, workspace_id, source_id, remote_item_id, key, title, status, chunk_count, metadata_json, last_seen_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_id, remote_item_id) DO UPDATE SET
        key = excluded.key,
        title = excluded.title,
        status = excluded.status,
        chunk_count = excluded.chunk_count,
        metadata_json = excluded.metadata_json,
        last_seen_at = excluded.last_seen_at,
        updated_at = excluded.updated_at,
        deleted_at = NULL,
        archived_at = NULL
    `).bind(
      newId("kdoc"),
      workspaceId,
      sourceId,
      item.id,
      item.key,
      item.key,
      item.status,
      item.chunks_count ?? null,
      JSON.stringify(item.metadata ?? {}),
      item.last_seen_at ?? null,
      now,
      now,
    ).run();
  }
}

function normalizePlatformExternalChannelId(platform: string, value: string): string {
  if (platform === "sms") {
    return normalizeSmsPhoneNumber(value);
  }
  return value.trim();
}

function normalizeDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new HTTPException(400, { message: `Invalid datetime: ${value}` });
  }
  return date.toISOString();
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
    JSON.stringify({
      ...input.metadata,
      input: {
        ...input,
        metadata: {
          ...(input.metadata ?? {}),
          userId: auth.userId,
        },
      },
    }),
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

async function decideApproval(env: Env, auth: AuthContext, approvalId: string, status: "approved" | "denied", request: Request): Promise<void> {
  const approval = await env.DB.prepare(`
    SELECT id, run_id, status
    FROM approvals
    WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL
  `).bind(auth.workspaceId, approvalId).first<{ id: string; run_id: string; status: string }>();
  if (!approval) {
    throw new HTTPException(404, { message: "Approval not found" });
  }
  if (approval.status !== "pending") {
    throw new HTTPException(409, { message: `Approval already ${approval.status}` });
  }

  const now = nowIso();
  const updates = [
    env.DB.prepare("UPDATE approvals SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'pending'")
      .bind(status, auth.userId, now, now, auth.workspaceId, approvalId),
    audit(env.DB, auth, `approval.${status}`, "approval", approvalId, request)
  ];

  if (status === "approved") {
    updates.push(
      env.DB.prepare("UPDATE agent_runs SET status = 'queued', updated_at = ? WHERE workspace_id = ? AND id = ?")
        .bind(now, auth.workspaceId, approval.run_id),
    );
    updates.push(
      env.DB.prepare(`
        INSERT INTO queue_jobs (id, workspace_id, queue_name, run_id, status, payload_json, created_at, updated_at)
        VALUES (?, ?, 'agent-runs', ?, 'queued', ?, ?, ?)
      `).bind(
        newId("qjob"),
        auth.workspaceId,
        approval.run_id,
        JSON.stringify({ type: "run.execute", runId: approval.run_id, workspaceId: auth.workspaceId }),
        now,
        now,
      ),
    );
  } else {
    updates.push(
      env.DB.prepare(`
        UPDATE agent_runs
        SET status = 'cancelled', cancelled_at = COALESCE(cancelled_at, ?), error_message = COALESCE(error_message, ?), updated_at = ?
        WHERE workspace_id = ? AND id = ?
      `).bind(now, `Approval denied for ${approvalId}`, now, auth.workspaceId, approval.run_id),
    );
  }

  await env.DB.batch(updates);
  if (status === "approved") {
    await env.AGENT_RUNS.send({ type: "run.execute", runId: approval.run_id, workspaceId: auth.workspaceId });
  }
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
