#!/usr/bin/env node
import { environmentNames, environments } from "../cloudflare/resource-plan.mjs";
import { existsSync, readFileSync } from "node:fs";

const userArgs = process.argv.slice(2);
const selectedEnv = userArgs.find(arg => !arg.startsWith("--")) ?? "dev";
loadDotEnv();
const botToken = requiredEnv("TELEGRAM_BOT_TOKEN");
const webhookSecret = requiredEnv("TELEGRAM_WEBHOOK_SECRET");

for (const envName of environmentNames(selectedEnv)) {
  const apiBaseUrl = process.env.API_BASE_URL
    ?? (process.env.CF_WORKERS_SUBDOMAIN
      ? `https://agentic-api${environments[envName].workerSuffix}.${process.env.CF_WORKERS_SUBDOMAIN}.workers.dev`
      : undefined);
  if (!apiBaseUrl) {
    throw new Error("Set API_BASE_URL or CF_WORKERS_SUBDOMAIN");
  }

  const webhookUrl = `${apiBaseUrl.replace(/\/$/, "")}/api/integrations/telegram/webhook`;
  console.log(`Setting Telegram webhook for ${envName}: ${webhookUrl}`);
  const response = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: webhookSecret,
      allowed_updates: ["message", "edited_message", "callback_query"],
      drop_pending_updates: false
    })
  });
  const data = await response.json();
  if (!response.ok || !data.ok) {
    throw new Error(`Telegram setWebhook failed: ${JSON.stringify(data)}`);
  }
  console.log(JSON.stringify(data, null, 2));
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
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
