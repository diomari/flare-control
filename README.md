# Cloudflare-Native Agent Orchestration Platform

A Hermes-inspired agent control center built for Cloudflare:

- Hono Workers for stateless APIs and webhooks.
- D1 as the relational control plane.
- R2 for files, traces, artifacts, memory payloads, and skill bundles.
- Queues for asynchronous execution and retries.
- Workflows for durable multi-step agent runs.
- Vectorize behind a pluggable vector-store interface.
- Cloudflare AI Gateway as the default model path, with direct Workers AI and external providers behind a provider abstraction.
- Built-in DuckDuckGo web-search tool for current/latest information.
- Durable Objects only for narrow coordination such as run locks and live sessions.

## Project Soul

Meet [Odi](soul.md), the project’s warm, encouraging fitness-and-health coach identity. The soul file defines the tone and decision style for future work in this repo.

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
