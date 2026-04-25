#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { configPaths, environmentNames, environments } from "./resource-plan.mjs";

const userArgs = process.argv.slice(2);
const args = new Set(userArgs);
const selectedEnv = userArgs.find(arg => !arg.startsWith("--")) ?? "all";
const dryRun = args.has("--dry-run");
const skipCreate = args.has("--skip-create");
const locationArg = userArgs.find(arg => arg.startsWith("--location="));
const location = locationArg ? locationArg.split("=")[1] : "apac";
const repoRoot = resolve(new URL("../..", import.meta.url).pathname);

loadDotEnv();
mkdirSync(resolve(repoRoot, ".cloudflare"), { recursive: true });

for (const envName of environmentNames(selectedEnv)) {
  const spec = environments[envName];
  console.log(`\n== ${envName} ==`);

  const resourceState = skipCreate
    ? readResourceState(envName, spec)
    : {
        environment: envName,
        d1: await ensureD1(spec.database, location),
        r2: await ensureR2(spec.bucket, location),
        queues: await ensureQueues(Object.values(spec.queues)),
        vectorize: await ensureVectorIndex(spec.vectorIndex),
        pages: await ensurePagesProject(spec.pagesProject),
        workflow: { name: spec.workflow, createdByDeploy: true }
      };

  if (dryRun) {
    console.log("Dry run: skipped writing resource state and Wrangler configs.");
  } else {
    writeResourceState(envName, resourceState);
    updateWranglerConfigs(envName, resourceState);
  }
}

console.log("\nCloudflare resource config is ready.");

async function ensureD1(name, location) {
  const existing = listD1().find(db => db.name === name);
  if (existing) {
    console.log(`D1 exists: ${name}`);
    return { name, id: existing.uuid ?? existing.id ?? existing.database_id };
  }

  runWrangler(["d1", "create", name, "--location", location]);
  if (dryRun) {
    return { name, id: `dry-run-${name}-id` };
  }
  const created = listD1().find(db => db.name === name);
  if (!created) throw new Error(`D1 database was created but not found in list output: ${name}`);
  console.log(`D1 created: ${name}`);
  return { name, id: created.uuid ?? created.id ?? created.database_id };
}

async function ensureR2(name, location) {
  const list = runWrangler(["r2", "bucket", "list"], { optional: true });
  if (list.includes(name)) {
    console.log(`R2 bucket exists: ${name}`);
    return { name };
  }
  runWrangler(["r2", "bucket", "create", name, "--location", location], { ignoreAlreadyExists: true });
  console.log(`R2 bucket ready: ${name}`);
  return { name };
}

async function ensureQueues(names) {
  const list = runWrangler(["queues", "list"], { optional: true });
  const created = {};
  for (const name of names) {
    if (!list.includes(name)) {
      runWrangler(["queues", "create", name], { ignoreAlreadyExists: true });
    }
    console.log(`Queue ready: ${name}`);
    created[name] = { name };
  }
  return created;
}

async function ensureVectorIndex(name) {
  const existing = listVectorize().find(index => index.name === name);
  if (existing) {
    console.log(`Vectorize index exists: ${name}`);
    return { name };
  }
  runWrangler([
    "vectorize",
    "create",
    name,
    "--preset",
    "@cf/baai/bge-base-en-v1.5",
    "--description",
    "Agentic semantic memory"
  ]);
  console.log(`Vectorize index created: ${name}`);
  return { name, preset: "@cf/baai/bge-base-en-v1.5" };
}

async function ensurePagesProject(name) {
  runWrangler(["pages", "project", "create", name, "--production-branch", "main"], {
    optional: true,
    ignoreAlreadyExists: true
  });
  console.log(`Pages project ready: ${name}`);
  return { name };
}

function listD1() {
  const output = runWrangler(["d1", "list", "--json"], { optional: true });
  return parseJsonArray(output);
}

function listVectorize() {
  const output = runWrangler(["vectorize", "list", "--json"], { optional: true });
  return parseJsonArray(output);
}

function runWrangler(wranglerArgs, options = {}) {
  const command = ["exec", "wrangler", ...wranglerArgs];
  console.log(`$ pnpm ${command.join(" ")}`);
  if (dryRun) return "";

  try {
    return execFileSync("pnpm", command, {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, HOME: process.env.HOME ?? "/tmp" },
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (error) {
    const stdout = error.stdout?.toString() ?? "";
    const stderr = error.stderr?.toString() ?? "";
    const output = `${stdout}\n${stderr}`;
    if (options.ignoreAlreadyExists && /already exists|already been taken|duplicate/i.test(output)) {
      return output;
    }
    if (options.optional && /not found|not authenticated|Authentication|login|OAuth|forbidden|already exists/i.test(output)) {
      console.warn(output.trim());
      return output;
    }
    throw error;
  }
}

function parseJsonArray(output) {
  const start = output.indexOf("[");
  const end = output.lastIndexOf("]");
  if (start < 0 || end < start) return [];
  try {
    const parsed = JSON.parse(output.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readResourceState(envName, spec) {
  const path = resolve(repoRoot, `.cloudflare/resources.${envName}.json`);
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
  return {
    environment: envName,
    d1: { name: spec.database, id: spec.databasePlaceholder },
    r2: { name: spec.bucket },
    queues: Object.fromEntries(Object.values(spec.queues).map(name => [name, { name }])),
    vectorize: { name: spec.vectorIndex },
    pages: { name: spec.pagesProject },
    workflow: { name: spec.workflow, createdByDeploy: true }
  };
}

function writeResourceState(envName, state) {
  const path = resolve(repoRoot, `.cloudflare/resources.${envName}.json`);
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
  console.log(`Wrote ${path}`);
}

function updateWranglerConfigs(envName, state) {
  updateWorkerConfig(configPaths.api, envName, section => {
    section.d1_databases[0].database_id = state.d1.id;
    section.d1_databases[0].database_name = state.d1.name;
  });
  updateWorkerConfig(configPaths.runtime, envName, section => {
    section.d1_databases[0].database_id = state.d1.id;
    section.d1_databases[0].database_name = state.d1.name;
  });
  updateWorkerConfig(configPaths.workflows, envName, section => {
    section.d1_databases[0].database_id = state.d1.id;
    section.d1_databases[0].database_name = state.d1.name;
  });
  updateAdminConfig(envName, state);
}

function updateWorkerConfig(configPath, envName, mutate) {
  const path = resolve(repoRoot, configPath);
  const config = JSON.parse(readFileSync(path, "utf8"));
  const section = envName === "dev" ? config : config.env[envName];
  mutate(section);
  writeJson(path, config);
}

function updateAdminConfig(envName, state) {
  const path = resolve(repoRoot, configPaths.admin);
  const config = JSON.parse(readFileSync(path, "utf8"));
  config.name = state.pages.name;
  if (process.env.CF_WORKERS_SUBDOMAIN) {
    config.vars.VITE_API_BASE_URL = `https://agentic-api${environments[envName].workerSuffix}.${process.env.CF_WORKERS_SUBDOMAIN}.workers.dev`;
  }
  writeJson(path, config);
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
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
