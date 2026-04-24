#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { environmentNames, environments } from "./resource-plan.mjs";

const userArgs = process.argv.slice(2);
const selectedEnv = userArgs.find(arg => !arg.startsWith("--")) ?? "dev";
const remote = userArgs.includes("--remote");
const repoRoot = new URL("../..", import.meta.url).pathname;

for (const envName of environmentNames(selectedEnv)) {
  const database = environments[envName].database;
  const args = [
    "exec",
    "wrangler",
    "d1",
    "migrations",
    "apply",
    database,
    "--config",
    "apps/api/wrangler.jsonc"
  ];
  if (envName !== "dev") args.push("--env", envName);
  if (remote) args.push("--remote");

  console.log(`$ pnpm ${args.join(" ")}`);
  execFileSync("pnpm", args, {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, HOME: process.env.HOME ?? "/tmp" }
  });
}
