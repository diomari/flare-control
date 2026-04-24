#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { environmentNames, environments } from "./resource-plan.mjs";

const userArgs = process.argv.slice(2);
const selectedEnv = userArgs.find(arg => !arg.startsWith("--")) ?? "dev";
const dryRun = userArgs.includes("--dry-run");
const repoRoot = new URL("../..", import.meta.url).pathname;

for (const envName of environmentNames(selectedEnv)) {
  console.log(`\n== Deploy ${envName} ==`);
  deployWorker("apps/api", envName);
  deployWorker("apps/runtime", envName);
  deployWorker("apps/workflows", envName);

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
