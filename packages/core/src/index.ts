import { z } from "zod";
import { DEFAULT_AGENT_SYSTEM_PROMPT } from "./soul";
export * from "./soul";

export const JsonRecord = z.record(z.unknown());

export const RunInput = z.object({
  input: z.string().min(1),
  trigger: z.enum(["manual", "telegram", "schedule", "webhook", "api"]).default("manual"),
  metadata: JsonRecord.default({})
});

export const AgentInput = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(""),
  role: z.string().max(500).default(""),
  instructions: z.string().max(20000).default(""),
  systemPrompt: z.string().max(20000).default(DEFAULT_AGENT_SYSTEM_PROMPT),
  modelProvider: z.string().default("workers-ai"),
  modelName: z.string().default("@cf/meta/llama-3.1-8b-instruct"),
  modelSettings: JsonRecord.default({}),
  memorySettings: JsonRecord.default({}),
  permissions: z.array(z.string()).default([])
});

export const SkillInput = z.object({
  name: z.string().min(1).max(120),
  slug: z.string().min(1).max(120),
  description: z.string().max(2000).default(""),
  runtimeType: z.enum(["prompt", "worker-function", "remote-mcp", "http", "workflow-template", "task-template"]),
  instructions: z.string().max(50000).default(""),
  inputSchema: JsonRecord.default({}),
  outputSchema: JsonRecord.default({}),
  permissions: z.array(z.string()).default([])
});

export const TelegramWebhookUpdate = z.object({
  update_id: z.number(),
  message: z.unknown().optional(),
  edited_message: z.unknown().optional(),
  callback_query: z.unknown().optional()
});

export type RunInput = z.infer<typeof RunInput>;
export type AgentInput = z.infer<typeof AgentInput>;
export type SkillInput = z.infer<typeof SkillInput>;

export type Permission =
  | "workspace.admin"
  | "agent.read"
  | "agent.write"
  | "agent.run"
  | "run.inspect"
  | "approval.write"
  | "skill.manage"
  | "memory.manage"
  | "integration.manage"
  | "settings.manage";

export type AuthContext = {
  userId: string;
  email: string;
  workspaceId: string;
  role: string;
  permissions: string[];
};

export type RunStatus =
  | "queued"
  | "running"
  | "approval_waiting"
  | "completed"
  | "failed"
  | "cancelled"
  | "retried";

export type ModelRequest = {
  runId: string;
  messages: Array<{ role: "system" | "user" | "assistant" | "tool"; content: string }>;
  model: string;
  settings?: Record<string, unknown>;
};

export type ModelResponse = {
  content: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    costUsd?: number;
  };
  toolCalls?: Array<{ name: string; input: unknown }>;
};

export type ModelChunk = {
  content?: string;
  done?: boolean;
};

export type EmbedRequest = {
  input: string[];
  model?: string;
};

export interface ModelProvider {
  complete(input: ModelRequest): Promise<ModelResponse>;
  stream?(input: ModelRequest): AsyncIterable<ModelChunk>;
  embed?(input: EmbedRequest): Promise<Embedding[]>;
}

export type Embedding = {
  id: string;
  values: number[];
  metadata?: Record<string, unknown>;
};

export type SkillContext = {
  workspaceId: string;
  agentId: string;
  runId: string;
  permissions: string[];
};

export type SkillResult = {
  output: unknown;
  artifacts?: Array<{ name: string; r2Key: string; mimeType?: string }>;
};

export interface SkillRuntime {
  execute(ctx: SkillContext, input: unknown): Promise<SkillResult>;
}

export type InboundMessage = {
  platform: "telegram" | "discord" | "slack" | "whatsapp" | "messenger" | "email" | "web";
  externalMessageId: string;
  channelExternalId: string;
  senderExternalId: string;
  text: string;
  raw: unknown;
};

export type MessageTarget = {
  platform: InboundMessage["platform"];
  channelExternalId: string;
  threadExternalId?: string;
};

export type OutboundMessage = {
  text: string;
  metadata?: Record<string, unknown>;
};

export type OutboundMessageResult = {
  externalMessageId?: string;
  raw?: unknown;
};

export interface PlatformAdapter {
  normalizeInbound(request: { json<T = unknown>(): Promise<T> }): Promise<InboundMessage>;
  sendMessage(target: MessageTarget, message: OutboundMessage): Promise<OutboundMessageResult>;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
}

export function hasPermission(auth: AuthContext, permission: string): boolean {
  return auth.permissions.includes("workspace.admin") || auth.permissions.includes(permission);
}
