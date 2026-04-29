import { AgentInput, AgentModelUpdateInputSchema, DEFAULT_AGENT_SYSTEM_PROMPT, RunInput, ScheduleInput, ScheduleUpdateInput, TaskInput, TaskUpdateInput, SkillInput, ToolBindingInput, ToolInput, computeNextCronOccurrence, hasPermission, newId, nowIso } from "@agentic/core";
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
      a.created_at,
      a.updated_at
    FROM agents a
    LEFT JOIN agent_versions av ON av.id = a.active_version_id
    WHERE a.workspace_id = ? AND a.deleted_at IS NULL
    ORDER BY a.updated_at DESC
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
      input.modelName,
      agent.model_settings_json ?? "{}",
      agent.memory_settings_json ?? "{}",
      agent.permissions_json ?? "[]",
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

  return c.json({ agentId: c.req.param("agentId"), activeVersionId: versionId, status: "updated", modelName: input.modelName });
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
