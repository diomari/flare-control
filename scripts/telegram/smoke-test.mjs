#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { environmentNames, environments } from "../cloudflare/resource-plan.mjs";

const userArgs = process.argv.slice(2);
const selectedEnv = userArgs.find(arg => !arg.startsWith("--")) ?? "dev";
const local = userArgs.includes("--local");
loadDotEnv();
const telegramChatId = process.env.TELEGRAM_CHAT_ID;
const repoRoot = new URL("../..", import.meta.url).pathname;

for (const envName of environmentNames(selectedEnv)) {
  console.log(`\n== Telegram smoke test (${envName}) ==`);
  const apiBaseUrl = process.env.API_BASE_URL
    ?? (process.env.CF_WORKERS_SUBDOMAIN
      ? `https://agentic-api${environments[envName].workerSuffix}.${process.env.CF_WORKERS_SUBDOMAIN}.workers.dev`
      : undefined);

  if (apiBaseUrl) {
    const health = await fetch(`${apiBaseUrl.replace(/\/$/, "")}/health`);
    console.log(`API health: ${health.status}`);
  } else {
    console.log("API health skipped: set API_BASE_URL or CF_WORKERS_SUBDOMAIN");
  }

  const whereChat = telegramChatId ? `WHERE tb.chat_id = '${telegramChatId.replaceAll("'", "''")}'` : "";
  execute(envName, `
SELECT tb.id AS binding_id, tb.chat_id, tb.enabled, a.id AS agent_id, a.name AS agent_name, mc.id AS channel_id
FROM telegram_bindings tb
JOIN agents a ON a.id = tb.agent_id
JOIN messaging_channels mc ON mc.id = tb.channel_id
${whereChat}
ORDER BY tb.created_at DESC
LIMIT 5;
`);

  execute(envName, `
SELECT id, status, trigger, input_summary, output_summary, error_message, created_at
FROM agent_runs
WHERE trigger = 'telegram'
ORDER BY created_at DESC
LIMIT 5;
`);

  execute(envName, `
SELECT id, direction, summary, external_message_id, created_at
FROM messages
WHERE platform = 'telegram'
ORDER BY created_at DESC
LIMIT 10;
`);

  execute(envName, `
SELECT id, queue_name, status, run_id, last_error, created_at, updated_at
FROM queue_jobs
WHERE queue_name IN ('webhook-events', 'notifications')
ORDER BY created_at DESC
LIMIT 10;
`);
}

function execute(envName, command) {
  const args = [
    "exec",
    "wrangler",
    "d1",
    "execute",
    environments[envName].database,
    "--config",
    "apps/api/wrangler.jsonc",
    "--command",
    command,
    "--json"
  ];
  if (envName !== "dev") args.push("--env", envName);
  args.push(local ? "--local" : "--remote");
  console.log(`$ pnpm ${args.join(" ")}`);
  execFileSync("pnpm", args, {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, HOME: process.env.HOME ?? "/tmp" }
  });
}

function loadDotEnv() {
  const path = new URL("../../.env", import.meta.url);
  if (!existsSync(path)) return;
  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    const raw = trimmed.slice(index + 1).trim();
    if (process.env[key] !== undefined) continue;
    process.env[key] = raw.replace(/^['"]|['"]$/g, "");
  }
}
