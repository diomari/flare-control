# Architecture

## Control Plane

D1 stores relational metadata for users, workspaces, agents, versions, runs, tasks, skills, memory records, message records, approvals, usage, and audit logs. Large bodies live in R2 and are referenced from D1 by object key.

The first deployment uses one D1 database with `workspace_id` indexes. The schema keeps workspace IDs on all tenant-scoped tables so hot workspaces can later move to a dedicated database.

## Runtime Plane

Workers remain stateless:

- `apps/api` handles admin APIs, auth/session bootstrap, CRUD, run enqueueing, and Telegram webhooks.
- `apps/runtime` consumes queues, executes agent runs, writes traces, stores memory, indexes memory, and sends notifications.
- `apps/workflows` provides durable orchestration for long-running runs and approval waits.

Model calls default through Cloudflare AI Gateway using the Workers AI binding. The agent version stores the provider choice, so direct Workers AI remains an explicit fallback path when needed.

Durable Objects are intentionally absent from the main scaffold. Add them later only for per-agent locks, live admin sessions, rate-limit buckets, and streaming fanout.

## Memory

Memory is split across:

- D1: compact memory records, scope, visibility, importance, retention metadata.
- R2: long-form payloads, transcripts, documents, chunks, and generated artifacts.
- Vectorize: semantic vectors with workspace/agent/user/channel metadata filters.

Retrieved memory must be treated as untrusted context unless it comes from an admin or system-authored source.

## Queues

- `webhook-events`: normalized platform events.
- `agent-runs`: run execution.
- `memory-index`: embedding and vector indexing.
- `notifications`: outbound messaging updates.
- `dead-letter`: retry exhaustion and operator recovery.

## API Surface

Implemented MVP routes include:

- `GET /api/auth/session`
- `GET /api/workspaces`
- `GET /api/workspaces/:workspaceId/overview`
- `GET|POST /api/workspaces/:workspaceId/agents`
- `GET /api/workspaces/:workspaceId/agents/:agentId`
- `POST /api/workspaces/:workspaceId/agents/:agentId/runs`
- `GET /api/workspaces/:workspaceId/runs`
- `GET /api/workspaces/:workspaceId/runs/:runId`
- `POST /api/workspaces/:workspaceId/runs/:runId/cancel`
- `GET|POST /api/workspaces/:workspaceId/skills`
- `GET /api/workspaces/:workspaceId/memory`
- `GET /api/workspaces/:workspaceId/approvals`
- `POST /api/workspaces/:workspaceId/approvals/:approvalId/approve`
- `POST /api/workspaces/:workspaceId/approvals/:approvalId/deny`
- `GET /api/workspaces/:workspaceId/messages`
- `GET /api/workspaces/:workspaceId/usage`
- `POST /api/integrations/telegram/webhook`

## Deployment Notes

Replace placeholder resource IDs in each `wrangler.jsonc`, then create:

- D1 database: `agentic-dev`
- R2 bucket: `agentic-dev-objects`
- Queues: `webhook-events`, `agent-runs`, `memory-index`, `notifications`, `dead-letter`
- Vectorize index: `agentic-memory`
- Workflow: `agentic-long-run`

Set secrets:

```bash
pnpm --dir apps/api exec wrangler secret put TELEGRAM_BOT_TOKEN
pnpm --dir apps/runtime exec wrangler secret put TELEGRAM_BOT_TOKEN
```

Apply D1 migrations:

```bash
pnpm --filter @agentic/db migrate:local
```
