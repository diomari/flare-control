#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { environmentNames, environments } from "./resource-plan.mjs";

const userArgs = process.argv.slice(2);
const selectedEnv = userArgs.find(arg => !arg.startsWith("--")) ?? "dev";
const dryRun = userArgs.includes("--dry-run");
const runtimeOnly = userArgs.includes("--runtime-only");
const repoRoot = new URL("../..", import.meta.url).pathname;

loadDotEnv();

for (const envName of environmentNames(selectedEnv)) {
  console.log(`\n== Deploy ${envName} ==`);
  deployWorker("apps/runtime", envName);

  if (!runtimeOnly) {
    deployWorker("apps/api", envName);
    deployWorker("apps/workflows", envName);
  }

  if (!runtimeOnly) {
    const apiBaseUrl = resolveApiBaseUrl(envName);
    if (!apiBaseUrl && envName !== "dev") {
      throw new Error(
        `Missing API base URL for ${envName}. Set CF_WORKERS_SUBDOMAIN or VITE_API_BASE_URL before deploying the admin Pages app.`,
      );
    }
    run(["--filter", "@agentic/admin", "build"], apiBaseUrl ? { VITE_API_BASE_URL: apiBaseUrl } : {});

    if (dryRun) {
      console.log(`Dry run: skipped Pages deploy for ${environments[envName].pagesProject}`);
      continue;
    }

    run([
      "--dir",
      "apps/admin",
      "exec",
      "wrangler",
      "pages",
      "deploy",
      "dist",
      "--project-name",
      environments[envName].pagesProject,
      "--branch",
      envName === "production" ? "main" : envName
    ]);
  }
}

function deployWorker(appDir, envName) {
  const args = ["--dir", appDir, "exec", "wrangler", "deploy"];
  if (dryRun) args.push("--dry-run", "--outdir", "dist");
  args.push("--env", envName === "dev" ? "" : envName);
  run(args);
}

function resolveApiBaseUrl(envName) {
  const configured = process.env.VITE_API_BASE_URL?.trim();
  if (!configured && !process.env.CF_WORKERS_SUBDOMAIN) return "";

  const apiHostname = normalizeWorkersHostname(
    process.env.CF_WORKERS_SUBDOMAIN?.trim() ?? "",
  );
  if (apiHostname) {
    return `https://agentic-api${environments[envName].workerSuffix}.${apiHostname}`;
  }

  return configured ?? "";
}

function normalizeWorkersHostname(value) {
  if (!value) return "";
  const stripped = value.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return stripped.endsWith(".workers.dev") ? stripped : `${stripped}.workers.dev`;
}

function run(args, extraEnv = {}) {
  console.log(`$ pnpm ${args.join(" ")}`);
  execFileSync("pnpm", args, {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv, HOME: dryRun ? "/tmp" : process.env.HOME ?? "/tmp" }
  });
}

function loadDotEnv() {
  for (const fileName of [".env", ".env.local"]) {
    const path = new URL(fileName, pathToFileURL(`${repoRoot}/`));
    if (!existsSync(path)) continue;
    const content = readFileSync(path, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (process.env[key] !== undefined) continue;
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  }
}
