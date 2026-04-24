import type { SkillContext, SkillResult, SkillRuntime } from "@agentic/core";
import { z } from "zod";

export const SkillManifest = z.object({
  name: z.string(),
  slug: z.string(),
  description: z.string().default(""),
  version: z.string().default("0.1.0"),
  runtimeType: z.enum(["prompt", "worker-function", "remote-mcp", "http", "workflow-template", "task-template"]),
  instructions: z.string().default(""),
  requiredTools: z.array(z.string()).default([]),
  inputSchema: z.record(z.unknown()).default({}),
  outputSchema: z.record(z.unknown()).default({}),
  permissions: z.array(z.string()).default([]),
  examples: z.array(z.unknown()).default([]),
  dependencies: z.array(z.string()).default([]),
  runtimeConstraints: z.record(z.unknown()).default({}),
  compatibility: z.record(z.unknown()).default({})
});

export type SkillManifest = z.infer<typeof SkillManifest>;

export class PromptSkillRuntime implements SkillRuntime {
  constructor(private readonly manifest: SkillManifest) {}

  async execute(ctx: SkillContext, input: unknown): Promise<SkillResult> {
    enforcePermissions(ctx.permissions, this.manifest.permissions);
    return {
      output: {
        kind: "prompt_skill",
        skill: this.manifest.slug,
        instructions: this.manifest.instructions,
        input
      }
    };
  }
}

export class HttpSkillRuntime implements SkillRuntime {
  constructor(
    private readonly manifest: SkillManifest,
    private readonly endpoint: string
  ) {}

  async execute(ctx: SkillContext, input: unknown): Promise<SkillResult> {
    enforcePermissions(ctx.permissions, this.manifest.permissions);
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ context: ctx, input })
    });
    if (!response.ok) {
      throw new Error(`Skill ${this.manifest.slug} failed with ${response.status}`);
    }
    return { output: await response.json() };
  }
}

export function adaptHermesSkill(raw: unknown): SkillManifest {
  const record = typeof raw === "object" && raw ? raw as Record<string, unknown> : {};
  return SkillManifest.parse({
    name: String(record.name ?? record.title ?? "Imported Hermes Skill"),
    slug: String(record.slug ?? record.name ?? "imported-hermes-skill").toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    description: String(record.description ?? ""),
    version: String(record.version ?? "0.1.0"),
    runtimeType: "prompt",
    instructions: String(record.instructions ?? record.prompt ?? ""),
    requiredTools: Array.isArray(record.requiredTools) ? record.requiredTools : [],
    inputSchema: typeof record.inputSchema === "object" && record.inputSchema ? record.inputSchema : {},
    outputSchema: typeof record.outputSchema === "object" && record.outputSchema ? record.outputSchema : {},
    permissions: Array.isArray(record.permissions) ? record.permissions : [],
    examples: Array.isArray(record.examples) ? record.examples : [],
    dependencies: Array.isArray(record.dependencies) ? record.dependencies : [],
    runtimeConstraints: typeof record.runtimeConstraints === "object" && record.runtimeConstraints ? record.runtimeConstraints : {},
    compatibility: { hermes: true, original: record.compatibility ?? {} }
  });
}

export function enforcePermissions(granted: string[], required: string[]): void {
  const missing = required.filter(permission => !granted.includes(permission) && !granted.includes("workspace.admin"));
  if (missing.length > 0) {
    throw new Error(`Skill permission denied: ${missing.join(", ")}`);
  }
}
