export const environments = {
  dev: {
    workerSuffix: "",
    database: "agentic-dev",
    databasePlaceholder: "replace-with-agentic-dev-d1-id",
    bucket: "agentic-dev-objects",
    vectorIndex: "agentic-dev-memory",
    workflow: "agentic-dev-long-run",
    pagesProject: "agentic-admin",
    queues: {
      webhookEvents: "agentic-dev-webhook-events",
      agentRuns: "agentic-dev-agent-runs",
      memoryIndex: "agentic-dev-memory-index",
      notifications: "agentic-dev-notifications",
      deadLetter: "agentic-dev-dead-letter"
    }
  },
  staging: {
    workerSuffix: "-staging",
    database: "agentic-staging",
    databasePlaceholder: "replace-with-agentic-staging-d1-id",
    bucket: "agentic-staging-objects",
    vectorIndex: "agentic-staging-memory",
    workflow: "agentic-staging-long-run",
    pagesProject: "agentic-admin-staging",
    queues: {
      webhookEvents: "agentic-staging-webhook-events",
      agentRuns: "agentic-staging-agent-runs",
      memoryIndex: "agentic-staging-memory-index",
      notifications: "agentic-staging-notifications",
      deadLetter: "agentic-staging-dead-letter"
    }
  },
  production: {
    workerSuffix: "-production",
    database: "agentic-production",
    databasePlaceholder: "replace-with-agentic-production-d1-id",
    bucket: "agentic-production-objects",
    vectorIndex: "agentic-production-memory",
    workflow: "agentic-production-long-run",
    pagesProject: "agentic-admin-production",
    queues: {
      webhookEvents: "agentic-production-webhook-events",
      agentRuns: "agentic-production-agent-runs",
      memoryIndex: "agentic-production-memory-index",
      notifications: "agentic-production-notifications",
      deadLetter: "agentic-production-dead-letter"
    }
  }
};

export const configPaths = {
  api: "apps/api/wrangler.jsonc",
  runtime: "apps/runtime/wrangler.jsonc",
  workflows: "apps/workflows/wrangler.jsonc",
  admin: "apps/admin/wrangler.jsonc"
};

export function environmentNames(selected) {
  if (!selected || selected === "all") return Object.keys(environments);
  if (!environments[selected]) {
    throw new Error(`Unknown environment "${selected}". Use dev, staging, production, or all.`);
  }
  return [selected];
}
