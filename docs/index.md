---
layout: home
hero:
  name: Flare Control
  text: Cloudflare-Native Agent Orchestration Platform.
  tagline: D1 control plane, queue runtime, durable workflows, Telegram and SMS, tools, skills, memory, and an admin dashboard.
  actions:
    - theme: brand
      text: Get started
      link: /getting-started
    - theme: alt
      text: Architecture
      link: /architecture
---

This documentation site reflects the current shipped state of the repo.

## What is included

- A control-plane API for session bootstrap, workspace access, CRUD operations, run enqueueing, and Telegram plus SMS webhook handling.
- A queue-driven runtime for run execution, task and schedule dispatch, approvals, memory indexing, and outbound messaging.
- A durable workflow layer for long-running runs that need approval waits or continuation.
- A React admin dashboard for operational visibility across agents, runs, tasks, schedules, skills, tools, memory, messaging, usage, security, and settings.

## Start here

1. Read [Getting Started](/getting-started) to install dependencies and boot the repo locally.
2. Read [Cloudflare Resources](/cloudflare-resources) to provision D1, R2, Queues, Vectorize, Pages, and Workflow bindings.
3. Read [Supabase Access](/supabase) if you need to connect Supabase through Hyperdrive and keep access agent-scoped.
4. Read [Telegram](/telegram) if you want the bot webhook, reminder parsing, and smoke test path.
5. Read [SMS](/sms) if you want self-hosted two-way SMS delivery through SMSGate Private Server.
6. Read [API Reference](/api-reference) if you need the current route surface.

## Current scope

The site documents what already exists in the repository today. It intentionally leaves out unfinished work from `TASKS.md` so the guidance stays aligned with the shipped code.
