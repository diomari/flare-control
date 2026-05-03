# Supabase Access

Use this guide when your data already lives in Supabase and you want Cloudflare Workers or agents to read or mutate it safely.

## Recommended Pattern

The default pattern here is:

```mermaid
flowchart LR
  A[Supabase Postgres] --> B[Hyperdrive]
  B --> C[agentic-runtime Worker]
  C --> D["supabase-read" built-in tool]
  D --> E[Selected agent]
```

Why this shape works:

- Hyperdrive gives Workers a fast, pooled connection to the underlying Postgres database.
- The runtime Worker owns the database connection and SQL execution path.
- This repo already enforces access at the tool layer, so you can scope one database tool to one agent or a small set of agents.

Use the Supabase JavaScript client only when you need Supabase-specific features such as auth, storage, or realtime APIs. For ordinary table reads and writes, direct Postgres access through Hyperdrive is the better default.

## Access Model

There are two separate layers:

1. Worker-level connectivity.
   - Hyperdrive is bound to a Worker, not to a single agent.
   - In this repo, the Hyperdrive binding belongs only in `apps/runtime`.

2. Agent-level authorization.
   - In this repo, tools are created in the API and then bound to one or more agents.
   - The runtime only executes a tool when the agent version has the needed permissions and the tool is bound to that agent.

That means Hyperdrive itself is not the access boundary. The access boundary is the combination of:

- a narrow built-in tool configuration,
- a restricted tool definition,
- and an agent-tool binding.

## 1. Create a Least-Privilege Supabase Role

Create a dedicated Postgres user for the Worker or MCP server. Keep the grants as narrow as possible for the workload.

If the Worker only needs read access:

```sql
CREATE ROLE app_reader LOGIN PASSWORD 'replace-with-a-strong-password';

GRANT CONNECT ON DATABASE postgres TO app_reader;
GRANT USAGE ON SCHEMA public TO app_reader;
GRANT SELECT ON TABLE public.customers TO app_reader;
GRANT SELECT ON TABLE public.orders TO app_reader;
GRANT SELECT ON TABLE public.events TO app_reader;
```

If the Worker needs to create and update rows, grant only the actions it actually needs:

```sql
CREATE ROLE app_worker LOGIN PASSWORD 'replace-with-a-strong-password';

GRANT CONNECT ON DATABASE postgres TO app_worker;
GRANT USAGE ON SCHEMA public TO app_worker;
GRANT SELECT, INSERT, UPDATE ON TABLE public.customers TO app_worker;
GRANT SELECT, INSERT, UPDATE ON TABLE public.orders TO app_worker;
GRANT SELECT ON TABLE public.events TO app_worker;
```

Adjust the table names and schema names to match your Supabase project.

Notes:

- Use the direct database endpoint from the Supabase database settings page.
- Do not use the pooled connection string for the Hyperdrive setup.
- Keep the password in a Cloudflare secret or environment secret, not in the browser or model prompt.

## 2. Add a Hyperdrive Binding

Hyperdrive is configured on the Worker that will talk to Supabase.

Example `wrangler.jsonc`:

```jsonc
{
  "compatibility_date": "2026-04-24",
  "compatibility_flags": ["nodejs_compat"],
  "hyperdrive": [
    {
      "binding": "HYPERDRIVE",
      "id": "<your-hyperdrive-id>"
    }
  ]
}
```

The Worker code should create a Postgres client from `env.HYPERDRIVE.connectionString`.

Example Worker:

```ts
import { Client } from "pg";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const client = new Client({
      connectionString: env.HYPERDRIVE.connectionString,
    });

    try {
      await client.connect();

      const result = await client.query(
        "SELECT id, status, created_at FROM public.orders ORDER BY created_at DESC LIMIT 20",
      );

      return Response.json({ rows: result.rows });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown database error";
      return Response.json({ error: message }, { status: 500 });
    }
  },
};
```

Install the driver in the Worker package:

```bash
pnpm add pg
pnpm add -D @types/pg
```

## 3. Create a `supabase-read` Tool

The first implementation in this repo is a built-in tool type named `supabase-read`.

Each tool is limited to one configured `public` table. No raw SQL is exposed to the model.

Recommended tool config:

```jsonc
{
  "slug": "supabase-orders",
  "name": "Supabase Orders",
  "type": "supabase-read",
  "config": {
    "table": "orders",
    "selectColumns": ["id", "status", "created_at"],
    "filterableColumns": ["status", "created_at"],
    "sortableColumns": ["created_at", "id"],
    "defaultSort": {
      "column": "created_at",
      "direction": "desc"
    },
    "maxLimit": 20,
    "description": "Read-only access to public.orders"
  },
  "permissions": ["supabase.read"]
}
```

The runtime validates requested columns, filters, sorting, limit, and offset against the tool config before building SQL.

## 4. Bind the Tool to an Agent

This repo already has the API surface for tools and agent bindings:

- create the tool with `POST /api/workspaces/:workspaceId/tools`
- bind it to a specific agent with `POST /api/workspaces/:workspaceId/agents/:agentId/tools`

Bind the tool only to the selected agent:

```jsonc
{
  "toolId": "tool_<id>",
  "enabled": true,
  "permissions": ["supabase.read"]
}
```

The agent version also needs the matching `supabase.read` permission. In this repo, tool execution is denied if the tool requires a permission that the agent version does not have.

## 5. Runtime Query Shape

The built-in `supabase-read` tool accepts a structured query shape:

```jsonc
{
  "filters": [
    { "column": "status", "operator": "eq", "value": "paid" }
  ],
  "sort": {
    "column": "created_at",
    "direction": "desc"
  },
  "limit": 10,
  "offset": 0
}
```

Supported operators in v1:

- `eq`
- `lt`
- `lte`
- `gt`
- `gte`
- `ilike`

Returned shape:

```jsonc
{
  "rows": [
    {
      "id": 123,
      "status": "paid",
      "created_at": "2026-04-30T09:00:00Z"
    }
  ],
  "meta": {
    "table": "orders",
    "returned": 1,
    "limit": 10,
    "offset": 0,
    "sort": {
      "column": "created_at",
      "direction": "desc"
    }
  }
}
```

## 6. Operational Checklist

- Create the Supabase role and confirm it can only read or mutate the tables it needs.
- Create the Hyperdrive configuration from the Supabase direct connection string:

```bash
pnpm exec wrangler hyperdrive create supabase-read-staging --connection-string="postgres://user:password@HOST:5432/postgres"
```

- Add the returned Hyperdrive id to `apps/runtime/wrangler.jsonc`.
- Create the tool in the repo API.
- Bind the tool only to the selected agent.
- Give the agent version the `supabase.read` permission.
- Test one read path before broadening access.

If you need Supabase-specific APIs later, add a separate path for `@supabase/supabase-js`. Keep the first read-only table query path on Hyperdrive.
