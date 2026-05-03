#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  environmentNames,
  environments,
} from "../cloudflare/resource-plan.mjs";

const DEFAULT_AGENT_MODEL_PROVIDER = "workers-ai-gateway";
const DEFAULT_AGENT_MODEL_NAME = "@cf/meta/llama-4-scout-17b-16e-instruct";

const userArgs = process.argv.slice(2);
const selectedEnv = userArgs.find((arg) => !arg.startsWith("--")) ?? "dev";
const local = userArgs.includes("--local");
const skipMigrations = userArgs.includes("--skip-migrations");
const repoRoot = new URL("../..", import.meta.url).pathname;
loadDotEnv();

const telegramChatId = requiredEnv("TELEGRAM_CHAT_ID");
const ownerEmail = process.env.AGENTIC_OWNER_EMAIL ?? "local-admin@example.com";
const workspaceName =
  process.env.AGENTIC_WORKSPACE_NAME ?? "Telegram Test Workspace";
const workspaceSlug = process.env.AGENTIC_WORKSPACE_SLUG;
const agentName = process.env.AGENTIC_AGENT_NAME ?? "Telegram Test Agent";
const agentModelProvider =
  process.env.AGENTIC_MODEL_PROVIDER ?? DEFAULT_AGENT_MODEL_PROVIDER;
const agentModelName =
  process.env.AGENTIC_MODEL_NAME ?? DEFAULT_AGENT_MODEL_NAME;
const telegramAccountName = process.env.TELEGRAM_ACCOUNT_NAME ?? "Telegram Bot";
const telegramChannelName =
  process.env.TELEGRAM_CHANNEL_NAME ?? `Telegram ${telegramChatId}`;
const projectSoul = readFileSync(
  new URL("../../soul.md", import.meta.url),
  "utf8",
);

for (const envName of environmentNames(selectedEnv)) {
  const ids = stableIds(envName, telegramChatId);
  const sql = buildSql(envName, ids);
  const dir = mkdtempSync(join(tmpdir(), "agentic-seed-"));
  const file = join(dir, `seed-${envName}.sql`);
  writeFileSync(file, sql);

  const args = [
    "exec",
    "wrangler",
    "d1",
    "execute",
    environments[envName].database,
    "--config",
    "apps/api/wrangler.jsonc",
    "--file",
    file,
    "--yes",
  ];
  if (envName !== "dev") args.push("--env", envName);
  args.push(local ? "--local" : "--remote");

  console.log(`\n== Seed Telegram binding (${envName}) ==`);
  if (!skipMigrations) {
    applyMigrations(envName);
  }
  assertSchemaReady(envName);
  console.log(`workspace_id=${ids.workspaceId}`);
  console.log(`agent_id=${ids.agentId}`);
  console.log(`telegram_chat_id=${telegramChatId}`);
  run(args);
}

function buildSql(envName, ids) {
  const now = new Date().toISOString();
  return `
INSERT OR IGNORE INTO users (id, email, name, access_subject, created_at, updated_at)
VALUES (${q(ids.userId)}, ${q(ownerEmail)}, ${q(ownerEmail)}, ${q(ownerEmail)}, ${q(now)}, ${q(now)});

INSERT OR IGNORE INTO workspaces (id, name, slug, settings_json, created_at, updated_at)
VALUES (${q(ids.workspaceId)}, ${q(workspaceName)}, ${q(workspaceSlug ?? `telegram-test-${envName}-${telegramChatId}`)}, '{}', ${q(now)}, ${q(now)});

INSERT OR IGNORE INTO roles (id, workspace_id, name, permissions_json, created_at, updated_at)
VALUES (${q(ids.roleId)}, ${q(ids.workspaceId)}, 'Owner', '["workspace.admin"]', ${q(now)}, ${q(now)});

INSERT OR IGNORE INTO workspace_members (id, workspace_id, user_id, role_id, status, created_at, updated_at)
VALUES (${q(ids.memberId)}, ${q(ids.workspaceId)}, ${q(ids.userId)}, ${q(ids.roleId)}, 'active', ${q(now)}, ${q(now)});

INSERT OR IGNORE INTO agents (id, workspace_id, active_version_id, name, description, status, created_at, updated_at)
VALUES (
  ${q(ids.agentId)},
  ${q(ids.workspaceId)},
  ${q(ids.agentVersionId)},
  ${q(agentName)},
  'Seeded agent for Telegram interaction testing.',
  'active',
  ${q(now)},
  ${q(now)}
);

UPDATE agents
SET
  active_version_id = ${q(ids.agentVersionId)},
  name = ${q(agentName)},
  description = 'Seeded agent for Telegram interaction testing.',
  status = 'active',
  updated_at = ${q(now)}
WHERE id = ${q(ids.agentId)};

INSERT OR IGNORE INTO agent_versions (
  id, workspace_id, agent_id, version, role, instructions, system_prompt, model_provider,
  model_name, model_settings_json, memory_settings_json, permissions_json, created_by, created_at
) VALUES (
  ${q(ids.agentVersionId)},
  ${q(ids.workspaceId)},
  ${q(ids.agentId)},
  1,
  'Telegram assistant',
  'Respond in the Odi voice from soul.md. Be warm, encouraging, practical, and concise. Ask for clarification when the request is ambiguous. Do not claim to have performed external actions unless a tool result confirms it.',
  ${q(projectSoul)},
  ${q(agentModelProvider)},
  ${q(agentModelName)},
  '{}',
  '{}',
  '["agent.run"]',
  ${q(ids.userId)},
  ${q(now)}
);

UPDATE agent_versions
SET
  role = 'Telegram assistant',
  instructions = 'Respond in the Odi voice from soul.md. Be warm, encouraging, practical, and concise. Ask for clarification when the request is ambiguous. Do not claim to have performed external actions unless a tool result confirms it.',
  system_prompt = ${q(projectSoul)},
  model_provider = ${q(agentModelProvider)},
  model_name = ${q(agentModelName)},
  model_settings_json = '{}',
  memory_settings_json = '{}',
  permissions_json = '["agent.run"]',
  created_by = ${q(ids.userId)}
WHERE id = ${q(ids.agentVersionId)};

INSERT OR IGNORE INTO messaging_accounts (
  id, workspace_id, platform, display_name, external_account_id, status, secret_ref, config_json, created_at, updated_at
) VALUES (
  ${q(ids.messagingAccountId)},
  ${q(ids.workspaceId)},
  'telegram',
  ${q(telegramAccountName)},
  'telegram-bot',
  'active',
  'TELEGRAM_BOT_TOKEN',
  '{}',
  ${q(now)},
  ${q(now)}
);

INSERT OR IGNORE INTO messaging_channels (
  id, workspace_id, account_id, platform, external_channel_id, name, permissions_json, created_at, updated_at
) VALUES (
  ${q(ids.messagingChannelId)},
  ${q(ids.workspaceId)},
  ${q(ids.messagingAccountId)},
  'telegram',
  ${q(telegramChatId)},
  ${q(telegramChannelName)},
  '["agent.run"]',
  ${q(now)},
  ${q(now)}
);

INSERT OR IGNORE INTO telegram_bindings (
  id, workspace_id, account_id, channel_id, agent_id, chat_id, thread_id, enabled, permissions_json, created_at, updated_at
) VALUES (
  ${q(ids.telegramBindingId)},
  ${q(ids.workspaceId)},
  ${q(ids.messagingAccountId)},
  ${q(ids.messagingChannelId)},
  ${q(ids.agentId)},
  ${q(telegramChatId)},
  NULL,
  1,
  '["agent.run"]',
  ${q(now)},
  ${q(now)}
);

INSERT OR IGNORE INTO inbound_bindings (
  id, workspace_id, account_id, channel_id, agent_id, platform, external_channel_id,
  external_thread_id, enabled, permissions_json, created_at, updated_at
) VALUES (
  ${q(`msgbind_seed_${suffix(envName, telegramChatId)}`)},
  ${q(ids.workspaceId)},
  ${q(ids.messagingAccountId)},
  ${q(ids.messagingChannelId)},
  ${q(ids.agentId)},
  'telegram',
  ${q(telegramChatId)},
  '',
  1,
  '["agent.run"]',
  ${q(now)},
  ${q(now)}
);

INSERT OR IGNORE INTO system_settings (id, workspace_id, key, value_json, created_at, updated_at)
VALUES (${q(ids.settingId)}, ${q(ids.workspaceId)}, ${q(`telegram_test_${envName}`)}, ${q(
    JSON.stringify({
      agentId: ids.agentId,
      channelId: ids.messagingChannelId,
      chatId: telegramChatId,
    }),
  )}, ${q(now)}, ${q(now)});

INSERT OR IGNORE INTO system_settings (id, workspace_id, key, value_json, created_at, updated_at)
VALUES (${q(`runtime_setting_${suffix(envName, telegramChatId)}`)}, ${q(ids.workspaceId)}, 'runtime_policy', ${q(JSON.stringify({
    maxRuntimeMs: 15 * 60 * 1000,
    maxSpendUsd: 5,
    allowedTools: [],
    allowedDomains: [],
    allowedSkills: [],
    lockTtlMs: 30 * 60 * 1000,
  }))}, ${q(now)}, ${q(now)});
`;
}

function stableIds(envName, chatId) {
  const suffix = slug(`${envName}-${chatId}`);
  return {
    userId: `user_seed_${suffix}`,
    workspaceId: `ws_seed_${suffix}`,
    roleId: `role_seed_${suffix}`,
    memberId: `member_seed_${suffix}`,
    agentId: `agent_seed_${suffix}`,
    agentVersionId: `agentver_seed_${suffix}`,
    messagingAccountId: `msgacct_seed_${suffix}`,
    messagingChannelId: `msgchan_seed_${suffix}`,
    telegramBindingId: `tgbind_seed_${suffix}`,
    settingId: `setting_seed_${suffix}`,
  };
}

function slug(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
}

function suffix(envName, chatId) {
  return slug(`${envName}-${chatId}`);
}

function q(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function run(args) {
  console.log(`$ pnpm ${args.join(" ")}`);
  execFileSync("pnpm", args, {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, HOME: process.env.HOME ?? "/tmp" },
  });
}

function applyMigrations(envName) {
  const args = [
    "exec",
    "wrangler",
    "d1",
    "migrations",
    "apply",
    environments[envName].database,
    "--config",
    "apps/api/wrangler.jsonc",
  ];
  if (envName !== "dev") args.push("--env", envName);
  args.push(local ? "--local" : "--remote");
  console.log(`$ pnpm ${args.join(" ")}`);
  execFileSync("pnpm", args, {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, HOME: process.env.HOME ?? "/tmp" },
  });
}

function assertSchemaReady(envName) {
  const args = [
    "exec",
    "wrangler",
    "d1",
    "execute",
    environments[envName].database,
    "--config",
    "apps/api/wrangler.jsonc",
    "--command",
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users';",
    "--json",
  ];
  if (envName !== "dev") args.push("--env", envName);
  args.push(local ? "--local" : "--remote");

  const output = execFileSync("pnpm", args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, HOME: process.env.HOME ?? "/tmp" },
  });

  if (!output.includes("users")) {
    const migrateCommand =
      envName === "dev" ? "pnpm cf:migrate" : `pnpm cf:migrate:${envName}`;
    throw new Error(
      `D1 schema is not ready for ${environments[envName].database}. Run ${migrateCommand}, then retry the seed.`,
    );
  }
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
