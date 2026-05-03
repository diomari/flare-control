# Cloudflare-Native Agent Orchestration Platform

<p align="left">
  <a href="https://pnpm.io/">
    <img
      src="https://img.shields.io/badge/pnpm-10.28.0-F69220?logo=pnpm&logoColor=white"
      alt="pnpm 10.28.0"
    />
  </a>
  <a href="https://www.typescriptlang.org/">
    <img
      src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white"
      alt="TypeScript"
    />
  </a>
  <a href="https://www.cloudflare.com/">
    <img
      src="https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white"
      alt="Cloudflare Workers"
    />
  </a>
  <a href="./package.json">
    <img
      src="https://img.shields.io/badge/version-0.1.0-6b7280"
      alt="Version 0.1.0"
    />
  </a>
</p>

> Alpha stage: the platform is usable, but features, workflows, and deployment details are still evolving.

<p align="center">
  <img src="./preview.jpg" alt="Dashboard preview 1" width="100%" />
  
</p>

A Cloudflare-native agent orchestration platform with a control plane, runtime plane, workflows, and admin dashboard:

- Hono Workers for stateless APIs and webhooks.
- D1 as the relational control plane.
- R2 for files, traces, artifacts, memory payloads, and skill bundles.
- Queues for asynchronous execution and retries.
- Workflows for durable multi-step agent runs.
- Vectorize behind a pluggable vector-store interface.
- Cloudflare AI Gateway as the default model path, with direct Workers AI and external providers behind a provider abstraction.
- Built-in DuckDuckGo web-search tool for current/latest information.
- Durable Objects only for narrow coordination such as run locks and live sessions.

## Current Features and Capabilities

This repo currently ships a Cloudflare-native agent orchestration platform with a split runtime model:

- A control-plane API in `apps/api` for session bootstrap, workspace access, CRUD operations, run enqueueing, and Telegram webhook handling.
- A queue-driven runtime in `apps/runtime` for executing runs, dispatching tasks and schedules, applying approvals, indexing memory, and sending outbound notifications.
- A durable workflow app in `apps/workflows` for long-running runs that need approval waits or multi-step continuation.
- A React admin dashboard in `apps/admin` for operational visibility and control.

The shipped capabilities include:

- Agent creation and per-agent model selection across supported Workers AI and AI Gateway model paths.
- Manual agent runs, run inspection, replay, cancel, trace viewing, and dead-letter review.
- Task and schedule CRUD, pause/resume/snooze/retry actions, and queue-backed dispatch for due work.
- Human approvals with approve/deny actions and approval-waiting run states.
- Skill registry management plus tool registry management with agent-tool bindings.
- Memory, messaging, and usage visibility in the admin console.
- Telegram webhook ingestion, direct replies, quick acknowledgements, and reminder parsing for one-off and recurring reminders.
- Self-hosted SMS ingestion and outbound delivery through SMSGate Private Server with bound sender-number access control.
- Runtime tool execution for HTTP tools, remote MCP tools, and built-in web search.
- Structured run tracing in R2 and vector indexing for memory retrieval.
- Workspace-level runtime policy enforcement for allowed tools, domains, skills, runtime limits, and spend limits.

Browse these docs locally with `pnpm docs:dev`.

<p align="center">
  <img src="./preview-2.jpg" alt="Dashboard preview 2" width="100%" />
</p>

## Project Soul

See [soul.md](soul.md) for the project agent baseline. That file defines the default tone and decision style for future work in this repo.

## Apps

- `apps/api`: Hono API, Cloudflare Access session resolution, CRUD routes, Telegram webhook.
- `apps/runtime`: Queue consumer and agent runtime skeleton.
- `apps/workflows`: Durable workflow class for long-running agent runs.
- `apps/admin`: React Vite control-room dashboard.

## Packages

- `packages/core`: shared types, validation schemas, permissions, IDs.
- `packages/db`: Drizzle schema plus SQL migration for D1.
- `packages/providers`: model and vector provider abstractions.
- `packages/skills`: skills registry and Hermes compatibility loader.
- `packages/telegram`: Telegram platform adapter.
- `packages/observability`: structured logs and usage event helpers.

## Local Setup

```bash
pnpm install
cp .env.example .env
cp apps/api/.dev.vars.example apps/api/.dev.vars
cp apps/runtime/.dev.vars.example apps/runtime/.dev.vars
cp apps/admin/.env.example apps/admin/.env.local
pnpm check
pnpm dev:api
pnpm dev:admin
```

## Cloudflare Resources

Provision Cloudflare resources with:

```bash
pnpm cf:provision
```

Then apply D1 migrations and deploy:

```bash
pnpm cf:migrate
pnpm cf:deploy
```

See [Cloudflare resources](docs/cloudflare-resources.md) for environment-specific resource names, secrets, migrations, and deployment order.

## Telegram Test Path

After Cloudflare resources and migrations are ready, seed a Telegram chat binding and register the webhook:

```bash
pnpm telegram:seed:staging
pnpm telegram:webhook:staging
pnpm cf:deploy:staging
```

Then send `/start`, `/help`, `/status`, `/run hello`, or normal text in the bound Telegram chat. Inspect recent Telegram runs with:

```bash
pnpm telegram:smoke:staging
```
