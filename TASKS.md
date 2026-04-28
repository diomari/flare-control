# Cloudflare Deployment Tasks

This tracks what is already implemented in the scaffold and what remains before the platform is deployable to a real Cloudflare account.

## Completed

- [x] Created TypeScript-first pnpm monorepo.
- [x] Added shared TypeScript config, workspace manifest, lockfile, README, and CI workflow.
- [x] Added Cloudflare Worker API app with Hono.
- [x] Added React Vite admin dashboard.
- [x] Added queue runtime Worker for async agent execution.
- [x] Added Cloudflare Workflow app for durable long-running orchestration.
- [x] Added D1 SQL migration for core relational tables.
- [x] Added Drizzle schema definitions for the same D1 model.
- [x] Added core validation schemas, ID helpers, shared runtime contracts, and permission helpers.
- [x] Added model provider abstraction with Workers AI implementation.
- [x] Added Vectorize-backed vector store abstraction.
- [x] Added Telegram platform adapter and webhook secret verification.
- [x] Added skills package with prompt/HTTP runtime support and Hermes-style manifest adapter.
- [x] Added structured logging helper package.
- [x] Added Wrangler configs for API, runtime, and workflows.
- [x] Configured bindings for D1, R2, Queues, Vectorize, Workers AI, and Workflows.
- [x] Implemented API routes for session, workspaces, overview, agents, runs, skills, memory, approvals, messages, usage, and Telegram webhook.
- [x] Implemented queue handlers for Telegram messages, agent run execution, memory indexing, and outbound Telegram notifications.
- [x] Implemented basic memory write and Vectorize indexing flow.
- [x] Implemented admin dashboard sections for overview, agents, runs, approvals, skills, memory, messaging, usage, security, and settings.
- [x] Added architecture documentation.
- [x] Verified TypeScript with `pnpm check`.
- [x] Verified admin production build with `pnpm --filter @agentic/admin build`.
- [x] Verified Worker bundles with Wrangler dry-runs using `HOME=/tmp`.
- [x] Verified migration SQL syntax with `sqlite3 :memory:`.
- [x] Added environment-specific Wrangler bindings for `dev`, `staging`, and `production`.
- [x] Added Cloudflare resource provisioning script for D1, R2, Queues, Vectorize, Pages, and Workflow configuration.
- [x] Added Cloudflare migration and deployment scripts.
- [x] Added dedicated runtime-only deploy command.
- [x] Added admin Pages Wrangler config.
- [x] Added production API base URL support in the admin app.
- [x] Added Cloudflare resource deployment documentation.
- [x] Added Telegram seed binding script.
- [x] Added Telegram webhook registration script.
- [x] Added Telegram smoke-test script.
- [x] Added Telegram command handling for `/start`, `/help`, `/status`, and `/run`.
- [x] Added outbound Telegram message logging.
- [x] Replaced the fixed Telegram `Thinking...` placeholder with a heuristic quick-reply policy.
- [x] Added Telegram outbound message truncation to stay within the platform character limit.
- [x] Added x-session-affinity for Workers AI calls, trimmed the runtime prompt/tool context, and edited Telegram replies in place for faster responses.
- [x] Fixed admin blank page by switching Vite entrypoint to `src/main.tsx`.
- [x] Fixed staging Pages deployment by removing unsupported Pages `staging` environment.
- [x] Fixed deploy script to call Wrangler directly instead of pnpm's reserved `deploy` command.
- [x] Updated secret commands to use `pnpm --dir <app> exec wrangler secret put`.
- [x] Updated Telegram seed script to apply D1 migrations before inserting seed data.
- [x] Added Telegram unbound-chat reply showing detected chat ID.
- [x] Added Telegram queue/message diagnostics to smoke test.
- [x] Added project soul file `soul.md` and linked it from the main README.
- [x] Wired the runtime and agent creation flow to use Odi from `soul.md` as the default system prompt.

## Remaining Before Cloudflare Deployment

### Cloudflare Resources

- [x] Define D1 databases for `dev`, `staging`, and `production`.
- [x] Add script to create D1 databases and write generated IDs back into Wrangler configs.
- [x] Define R2 buckets for each environment.
- [x] Add script to create Queues: `webhook-events`, `agent-runs`, `memory-index`, `notifications`, and `dead-letter`.
- [x] Confirm each queue has intended producer and consumer Worker bindings in Wrangler configs.
- [x] Add script to create Vectorize indexes with the Workers AI BGE base preset.
- [x] Configure Workflows in Wrangler; Workflow resources are created by deployment.
- [x] Choose Cloudflare Pages for admin and add Pages config.
- [x] Run `pnpm cf:provision` against an authenticated Cloudflare account for at least staging.
- [ ] Run `pnpm cf:provision` for production when ready.
- [ ] Commit account-specific D1 IDs only if the repo is private; otherwise keep `.cloudflare/resources.*.json` private and inject IDs through deployment process.

### Secrets And Environment

- [x] Set `TELEGRAM_BOT_TOKEN` for `apps/api` and `apps/runtime` in staging.
- [x] Set a non-empty `TELEGRAM_WEBHOOK_SECRET` for `apps/api` in staging.
- [ ] Set production Telegram secrets when ready.
- [ ] Add provider credentials strategy for OpenAI, Anthropic, Gemini, Groq, and any MCP credentials.
- [ ] Decide whether secrets live in Wrangler secrets or Cloudflare Secrets Store.
- [ ] Configure Cloudflare Access for the admin domain.
- [ ] Configure Access identity headers and allowed users/groups.
- [x] Add environment-specific vars for environment name, default workspace name, and admin public API base URL.
- [x] Add vars/settings for default model.
- [ ] Add vars/settings for allowed origins.

### Database And Data Bootstrapping

- [x] Apply D1 migrations remotely for staging through seed/migration flow.
- [ ] Apply D1 migrations remotely for production when ready.
- [x] Add seed script for the initial owner, workspace, owner role, default settings, and optional demo agent.
- [x] Add migration command scripts for `dev`, `staging`, and `production`.
- [ ] Add rollback/export notes for D1 migration failures.
- [ ] Add seed data for default skills, tools, rate-limit settings, and budget policies.

### Telegram Deployment

- [x] Register the Telegram bot with BotFather.
- [x] Set the Telegram webhook URL to `/api/integrations/telegram/webhook`.
- [x] Include Telegram secret token when registering the webhook.
- [x] Add an admin UI flow or seed script for creating `messaging_accounts`, `messaging_channels`, and `telegram_bindings`.
- [ ] Confirm `/start`, `/help`, `/run`, and `/status` replies against a real Telegram chat after latest redeploy.
- [ ] If bot does not reply, run `pnpm telegram:smoke:staging` and inspect inbound `messages`, `queue_jobs`, and `agent_runs`.
- [ ] Confirm `TELEGRAM_CHAT_ID` in `.env` matches the chat ID reported by the unbound-chat fallback.
- [ ] Confirm runtime Worker is deployed after API changes and has `TELEGRAM_BOT_TOKEN` set.
- [ ] Implement full `/agents`, `/pause`, `/resume`, `/approve`, and `/cancel` behavior.
- [ ] Add attachment handling for Telegram files, voice messages, and media downloads into R2.
- [x] Add outbound message logging for Telegram replies.

### Automation And Reminders

- [x] Add first-class task and schedule tables to the D1 model.
- [x] Add task and schedule CRUD routes in the API.
- [x] Add minute-level cron dispatch for due tasks and recurring schedules.
- [x] Add Telegram reminder parsing for one-off reminders and simple recurring schedules.
- [x] Add admin dashboard screens for tasks and schedules.
- [x] Add direct Telegram delivery for reminder tasks.
- [x] Add agent-backed task execution for reminder tasks that need generated output.
- [ ] Add richer timezone-aware parsing and per-workspace timezone preferences.
- [ ] Add broader natural-language reminder syntax beyond the current simple patterns.
- [ ] Add non-Telegram reminder delivery for Slack, email, Discord, and web chat.
- [ ] Add task history, snooze history, and schedule fire history views.

### Runtime Hardening

- [x] Add real per-agent concurrency locking with a narrow Durable Object or other coordination mechanism.
- [x] Add cancellation checks between model/tool/skill steps.
- [x] Add retry policy and dead-letter recovery UI/actions.
- [x] Add approval continuation behavior after an approval is approved.
- [x] Add task priority handling beyond queue FIFO.
- [x] Add max runtime, max spend, allowed domains, allowed tools, and allowed skills enforcement.
- [x] Add run replay and retry endpoints.
- [x] Add structured trace payload uploads to R2 for full prompts, tool calls, and long logs.
- [x] Add a tool execution loop so model tool calls can execute HTTP and remote MCP tools and continue the run.
- [x] Add tools CRUD and agent binding surfaces in the API and admin UI.
- [x] Add HTTP/remote MCP tool allowlists and approval-required gating.
- [x] Add built-in DuckDuckGo `web-search` tool for current/latest information.
- [x] Add agent model selector on the agents screen and per-agent inline model updates.

### Skills And Tools

- [ ] Persist skill bundle uploads to R2.
- [ ] Add skill install/update/remove endpoints.
- [ ] Add skill test-run endpoint.
- [ ] Add per-agent and per-workspace skill permission management UI.
- [ ] Add remote MCP tool execution adapter.
- [ ] Add HTTP tool execution adapter with domain allowlists.
- [ ] Add TypeScript Worker-function skill execution design or sandbox boundary.
- [ ] Add Hermes skill folder importer CLI or admin upload flow.
- [ ] Add skill usage analytics.

### Memory And Retrieval

- [ ] Add summarization jobs for conversations, runs, and long memory payloads.
- [ ] Add memory deduplication and importance scoring.
- [ ] Add memory expiry, archival, export, delete, and retention jobs.
- [ ] Add scoped semantic search flow that combines Vectorize results with D1 permission filters.
- [ ] Add R2 payload reads for selected long-form memories.
- [ ] Add admin edit/delete/disable actions for memory records.
- [ ] Add prompt-injection test fixtures for retrieved memory and external documents.

### Admin Dashboard

- [x] Add production API base URL handling.
- [ ] Add Cloudflare Access-authenticated session error states.
- [ ] Add forms for Telegram bindings, schedules, tools, provider credentials, memory policies, and system settings.
- [ ] Add run detail page that fetches `/runs/:runId` and displays steps/traces.
- [ ] Add queue and workflow monitoring pages.
- [ ] Add bulk actions for agents and runs.
- [ ] Add pagination, filtering, and search for large lists.
- [ ] Add loading and empty states for each section.
- [ ] Add real-time updates with polling first, then optional Durable Object SSE/WebSocket fanout.

### Deployment And CI/CD

- [x] Add separate Wrangler environment sections for `dev`, `staging`, and `production`.
- [ ] Add GitHub Actions deploy workflow for API, runtime, workflows, and admin.
- [ ] Add CI migration dry-run checks.
- [x] Add deployment order documentation: resources, migrations, Workers, admin, Telegram webhook.
- [x] Add Cloudflare Pages build/deploy command for admin.
- [ ] Add smoke test script for deployed health/session routes.
- [ ] Add post-deploy check for queue consumers, Vectorize, R2 writes, and Telegram webhook.

### Observability And Operations

- [ ] Add request IDs, run IDs, and trace IDs to every API/runtime log line.
- [x] Add basic D1 diagnostics for Telegram webhook queue jobs and message logs.
- [ ] Add usage event writes for model calls, tool calls, skill calls, queue latency, and workflow duration.
- [ ] Add optional Sentry or equivalent error monitoring.
- [ ] Add D1 backup/export schedule to R2.
- [ ] Add R2 lifecycle policies for logs, transcripts, files, artifacts, and skill bundles.
- [ ] Add operational runbook for failed queues, stuck approvals, cancelled runs, and provider outages.
- [ ] Add cost dashboards for workspace, agent, provider, model, skill, and messaging usage.

### Testing

- [ ] Add unit tests for Zod schemas, permission checks, Telegram normalization, prompt assembly, and memory retrieval filters.
- [ ] Add API route tests with a Worker test runtime.
- [ ] Add queue consumer integration tests.
- [ ] Add Workflow tests for approval waits and continuation.
- [ ] Add Telegram webhook idempotency tests.
- [ ] Add Telegram end-to-end smoke test against staging after deployment.
- [ ] Add admin UI smoke tests.
- [ ] Add security tests for workspace isolation and prompt-injection handling.

## Minimum Deployable Slice

The shortest path to a first Cloudflare deployment is:

1. Create Cloudflare resources and replace Wrangler placeholder IDs.
2. Configure Cloudflare Access and Telegram secrets.
3. Apply D1 migrations remotely.
4. Seed one owner, workspace, role, agent, Telegram account/channel/binding, and default settings.
5. Deploy API, runtime, workflows, and admin.
6. Register Telegram webhook.
7. Run smoke tests: health check, session, create/run agent, Telegram message to run, memory write, Vectorize index, admin run inspection.

## Current Priority

The current focus is proving Telegram-to-agent interaction on staging.

1. Redeploy latest API/runtime changes:

```bash
pnpm cf:deploy:staging
```

2. Send `/start` to the bot.

3. If the bot replies with an unbound chat message, copy the shown chat ID into `.env` as `TELEGRAM_CHAT_ID`, then run:

```bash
pnpm telegram:seed:staging
pnpm cf:deploy:staging
```

4. Send:

```text
/run say hello from my Cloudflare agent
/status
```

5. Inspect state:

```bash
pnpm telegram:smoke:staging
```

Expected signs of success:

- `messages` has inbound Telegram rows.
- `queue_jobs` has `webhook-events` rows moving to `completed`.
- `agent_runs` has a Telegram-triggered run.
- `messages` has outbound Telegram rows after runtime sends a reply.
