import { z } from "zod";
import { DEFAULT_AGENT_SYSTEM_PROMPT } from "./soul";
export * from "./soul";

export const JsonRecord = z.record(z.unknown());

export const DEFAULT_AGENT_MODEL_PROVIDER = "workers-ai-gateway";
export const DEFAULT_PROJECT_TIMEZONE = "Asia/Manila";
export type AgentModelMetadata = {
  id: string;
  label: string;
  supportsNativeToolCalling: boolean;
};

export const AGENT_MODEL_OPTIONS = [
  {
    id: "@cf/google/gemma-4-26b-a4b-it",
    label: "Google Gemma 4 26B",
    supportsNativeToolCalling: true,
  },
  {
    id: "@cf/meta/llama-4-scout-17b-16e-instruct",
    label: "Meta Llama 4 Scout 17B",
    supportsNativeToolCalling: true,
  },
  {
    id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    label: "Meta Llama 3.3 70B Fast",
    supportsNativeToolCalling: true,
  },
  {
    id: "@cf/meta/llama-3.1-8b-instruct-fast",
    label: "Meta Llama 3.1 8B Fast",
    supportsNativeToolCalling: false,
  },
  {
    id: "@cf/openai/gpt-oss-20b",
    label: "OpenAI GPT-OSS 20B",
    supportsNativeToolCalling: true,
  },
  {
    id: "@cf/openai/gpt-oss-120b",
    label: "OpenAI GPT-OSS 120B",
    supportsNativeToolCalling: true,
  },
  {
    id: "@cf/zai-org/glm-4.7-flash",
    label: "Zhipu GLM 4.7 Flash",
    supportsNativeToolCalling: true,
  },
  {
    id: "@cf/nvidia/nemotron-3-120b-a12b",
    label: "NVIDIA Nemotron 3 120B",
    supportsNativeToolCalling: true,
  },
  {
    id: "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b",
    label: "DeepSeek R1 Distill Qwen 32B",
    supportsNativeToolCalling: false,
  },
  {
    id: "@hf/nousresearch/hermes-2-pro-mistral-7b",
    label: "Nous Hermes 2 Pro Mistral 7B",
    supportsNativeToolCalling: false,
  },
] as const satisfies readonly AgentModelMetadata[];
export const AGENT_MODEL_NAME_OPTIONS = AGENT_MODEL_OPTIONS.map((model) => model.id) as [
  (typeof AGENT_MODEL_OPTIONS)[number]["id"],
  ...(typeof AGENT_MODEL_OPTIONS)[number]["id"][],
];
export const DEFAULT_AGENT_MODEL_NAME =
  "@cf/meta/llama-4-scout-17b-16e-instruct";
export const AgentModelNameSchema = z.enum(AGENT_MODEL_NAME_OPTIONS);

export function getAgentModelMetadata(modelName?: string): (typeof AGENT_MODEL_OPTIONS)[number] {
  return AGENT_MODEL_OPTIONS.find((model) => model.id === modelName)
    ?? AGENT_MODEL_OPTIONS.find((model) => model.id === DEFAULT_AGENT_MODEL_NAME)
    ?? AGENT_MODEL_OPTIONS[0];
}

export function supportsNativeToolCalling(modelName?: string): boolean {
  return getAgentModelMetadata(modelName).supportsNativeToolCalling;
}

export const RunInput = z.object({
  input: z.string().min(1),
  trigger: z
    .enum(["manual", "telegram", "sms", "schedule", "webhook", "api"])
    .default("manual"),
  metadata: JsonRecord.default({}),
});

export const AgentInput = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(""),
  role: z.string().max(500).default(""),
  instructions: z.string().max(20000).default(""),
  systemPrompt: z.string().max(20000).default(DEFAULT_AGENT_SYSTEM_PROMPT),
  modelProvider: z
    .enum(["workers-ai-gateway", "workers-ai"])
    .default(DEFAULT_AGENT_MODEL_PROVIDER),
  modelName: AgentModelNameSchema.default(DEFAULT_AGENT_MODEL_NAME),
  modelSettings: JsonRecord.default({}),
  memorySettings: JsonRecord.default({}),
  permissions: z.array(z.string()).default([]),
});

export const AgentModelUpdateInputSchema = z.object({
  modelName: AgentModelNameSchema.optional(),
  permissions: z.array(z.string()).optional(),
}).refine(
  input => input.modelName !== undefined || input.permissions !== undefined,
  { message: "At least one field must be provided" },
);

export const SkillInput = z.object({
  name: z.string().min(1).max(120),
  slug: z.string().min(1).max(120),
  description: z.string().max(2000).default(""),
  runtimeType: z.enum([
    "prompt",
    "worker-function",
    "remote-mcp",
    "http",
    "workflow-template",
    "task-template",
  ]),
  instructions: z.string().max(50000).default(""),
  inputSchema: JsonRecord.default({}),
  outputSchema: JsonRecord.default({}),
  permissions: z.array(z.string()).default([]),
});

export const ToolInput = z.object({
  name: z.string().min(1).max(120),
  slug: z.string().min(1).max(120),
  type: z.enum(["http", "remote-mcp", "web-search", "supabase-read"]),
  config: JsonRecord.default({}),
  permissions: z.array(z.string()).default([]),
});

export const ToolBindingInput = z.object({
  toolId: z.string().min(1),
  enabled: z.boolean().default(true),
  permissions: z.array(z.string()).default([]),
});

export const KnowledgeSourceTypeSchema = z.enum(["r2-upload", "website"]);
export const KnowledgeVisibilitySchema = z.enum(["agent_shared", "user_private"]);
export const KnowledgeProviderSchema = z.enum(["cloudflare-ai-search"]);

export const KnowledgeSourceInput = z.object({
  agentId: z.string().min(1),
  type: KnowledgeSourceTypeSchema,
  displayName: z.string().min(1).max(200),
  visibility: KnowledgeVisibilitySchema,
  websiteUrl: z.string().url().max(2000).optional(),
  fileName: z.string().max(255).optional(),
  mimeType: z.string().max(255).optional(),
  userScope: z.enum(["self"]).optional(),
  metadata: JsonRecord.default({}),
});

export const TaskStatusSchema = z.enum([
  "scheduled",
  "queued",
  "running",
  "paused",
  "completed",
  "failed",
  "cancelled",
]);

export const TaskDeliveryModeSchema = z.enum(["direct", "agent"]);

export const AutomationTargetPlatformSchema = z.enum([
  "telegram",
  "sms",
  "internal",
]);

export const TaskInput = z.object({
  title: z.string().min(1).max(200),
  dueAt: z.string().min(1),
  priority: z.number().int().min(0).max(1000).default(100),
  deliveryMode: TaskDeliveryModeSchema.default("direct"),
  platform: AutomationTargetPlatformSchema.default("telegram"),
  channelId: z.string().max(120).optional(),
  channelExternalId: z.string().max(120).optional(),
  agentId: z.string().max(120).optional(),
  message: z.string().min(1).max(8000),
  timezone: z.string().max(120).default(DEFAULT_PROJECT_TIMEZONE),
  metadata: JsonRecord.default({}),
});

export const TaskUpdateInput = z.object({
  title: z.string().min(1).max(200).optional(),
  dueAt: z.string().min(1).optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  status: TaskStatusSchema.optional(),
  deliveryMode: TaskDeliveryModeSchema.optional(),
  platform: AutomationTargetPlatformSchema.optional(),
  channelId: z.string().max(120).optional(),
  channelExternalId: z.string().max(120).optional(),
  agentId: z.string().max(120).optional(),
  message: z.string().min(1).max(8000).optional(),
  timezone: z.string().max(120).optional(),
  metadata: JsonRecord.optional(),
});

export const ScheduleInput = z.object({
  name: z.string().min(1).max(120),
  cron: z.string().min(1).max(120),
  timezone: z.string().max(120).default(DEFAULT_PROJECT_TIMEZONE),
  enabled: z.boolean().default(true),
  deliveryMode: TaskDeliveryModeSchema.default("direct"),
  platform: AutomationTargetPlatformSchema.default("telegram"),
  channelId: z.string().max(120).optional(),
  channelExternalId: z.string().max(120).optional(),
  agentId: z.string().max(120).optional(),
  message: z.string().min(1).max(8000),
  metadata: JsonRecord.default({}),
});

export const ScheduleUpdateInput = z.object({
  name: z.string().min(1).max(120).optional(),
  cron: z.string().min(1).max(120).optional(),
  timezone: z.string().max(120).optional(),
  enabled: z.boolean().optional(),
  deliveryMode: TaskDeliveryModeSchema.optional(),
  platform: AutomationTargetPlatformSchema.optional(),
  channelId: z.string().max(120).optional(),
  channelExternalId: z.string().max(120).optional(),
  agentId: z.string().max(120).optional(),
  message: z.string().min(1).max(8000).optional(),
  metadata: JsonRecord.optional(),
});

export const TelegramWebhookUpdate = z.object({
  update_id: z.number(),
  message: z.unknown().optional(),
  edited_message: z.unknown().optional(),
  callback_query: z.unknown().optional(),
});

export type RunInput = z.infer<typeof RunInput>;
export type AgentInput = z.infer<typeof AgentInput>;
export type AgentModelName = z.infer<typeof AgentModelNameSchema>;
export type AgentModelUpdateInput = z.infer<typeof AgentModelUpdateInputSchema>;
export type SkillInput = z.infer<typeof SkillInput>;
export type ToolInput = z.infer<typeof ToolInput>;
export type ToolBindingInput = z.infer<typeof ToolBindingInput>;
export type KnowledgeSourceInput = z.infer<typeof KnowledgeSourceInput>;
export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export type TaskDeliveryMode = z.infer<typeof TaskDeliveryModeSchema>;
export type AutomationTargetPlatform = z.infer<typeof AutomationTargetPlatformSchema>;
export type TaskInput = z.infer<typeof TaskInput>;
export type TaskUpdateInput = z.infer<typeof TaskUpdateInput>;
export type ScheduleInput = z.infer<typeof ScheduleInput>;
export type ScheduleUpdateInput = z.infer<typeof ScheduleUpdateInput>;
export type AgentModelProvider = z.infer<typeof AgentInput>["modelProvider"];
export type KnowledgeSourceType = z.infer<typeof KnowledgeSourceTypeSchema>;
export type KnowledgeVisibility = z.infer<typeof KnowledgeVisibilitySchema>;
export type KnowledgeProvider = z.infer<typeof KnowledgeProviderSchema>;

export type Permission =
  | "workspace.admin"
  | "agent.read"
  | "agent.write"
  | "agent.run"
  | "supabase.read"
  | "run.inspect"
  | "approval.write"
  | "skill.manage"
  | "tool.manage"
  | "task.manage"
  | "schedule.manage"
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

export type ToolKind = "http" | "remote-mcp" | "web-search" | "supabase-read";

export type ToolDefinition = {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  type: ToolKind;
  config: Record<string, unknown>;
  permissions: string[];
};

export type ToolCall = {
  name: string;
  input: unknown;
  id?: string;
};

export type ToolExecutionRequest = {
  workspaceId: string;
  agentId: string;
  runId: string;
  tool: ToolDefinition;
  call: ToolCall;
};

export type ToolExecutionResult = {
  tool: string;
  output: unknown;
  raw?: unknown;
  costUsd?: number;
};

export interface ToolRuntime {
  execute(input: ToolExecutionRequest): Promise<ToolExecutionResult>;
}

export type ModelRequest = {
  runId: string;
  messages: Array<{
    role: "system" | "user" | "assistant" | "tool";
    content: string;
  }>;
  model: string;
  settings?: Record<string, unknown>;
  tools?: ModelToolDefinition[];
};

export type ModelToolDefinition = {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
};

export type ModelResponse = {
  content: string;
  gatewayLogId?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    costUsd?: number;
  };
  toolCalls?: ToolCall[];
};

export type ModelChunk = {
  content?: string;
  toolCalls?: ToolCall[];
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
  platform:
    | "telegram"
    | "sms"
    | "discord"
    | "slack"
    | "whatsapp"
    | "messenger"
    | "email"
    | "web";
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
  normalizeInbound(request: {
    json<T = unknown>(): Promise<T>;
  }): Promise<InboundMessage>;
  sendMessage(
    target: MessageTarget,
    message: OutboundMessage,
  ): Promise<OutboundMessageResult>;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
}

export function hasPermission(auth: AuthContext, permission: string): boolean {
  return (
    auth.permissions.includes("workspace.admin") ||
    auth.permissions.includes(permission)
  );
}

export function computeNextCronOccurrence(
  cron: string,
  timezone: string,
  fromIso: string = nowIso(),
): string | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;

  const from = new Date(fromIso);
  if (Number.isNaN(from.getTime())) return null;

  const candidate = new Date(from.getTime());
  candidate.setUTCSeconds(0, 0);
  candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);

  for (let i = 0; i < 525600; i += 1) {
    if (matchesCron(candidate, parts, timezone)) {
      return candidate.toISOString();
    }
    candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);
  }

  return null;
}

function matchesCron(
  date: Date,
  parts: [string, string, string, string, string] | string[],
  timezone: string,
): boolean {
  const zoned = getZonedDateParts(date, timezone);
  if (!zoned) return false;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  const domWildcard = dayOfMonth.trim() === "*";
  const dowWildcard = dayOfWeek.trim() === "*";

  const minuteMatch = cronFieldMatches(zoned.minute, minute, 0, 59);
  const hourMatch = cronFieldMatches(zoned.hour, hour, 0, 23);
  const monthMatch = cronFieldMatches(zoned.month, month, 1, 12);
  const domMatch = cronFieldMatches(zoned.dayOfMonth, dayOfMonth, 1, 31);
  const dowMatch = cronFieldMatches(zoned.dayOfWeek, dayOfWeek, 0, 6);

  const dayMatch = domWildcard && dowWildcard
    ? true
    : domWildcard
      ? dowMatch
      : dowWildcard
        ? domMatch
        : domMatch || dowMatch;

  return minuteMatch && hourMatch && monthMatch && dayMatch;
}

function getZonedDateParts(date: Date, timezone: string): {
  minute: number;
  hour: number;
  dayOfMonth: number;
  month: number;
  dayOfWeek: number;
} | null {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hour12: false,
    });
    const parts = formatter.formatToParts(date);
    const lookup = new Map(parts.map((part) => [part.type, part.value]));
    const weekdayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    const weekday = lookup.get("weekday");
    return {
      minute: Number(lookup.get("minute")),
      hour: Number(lookup.get("hour")),
      dayOfMonth: Number(lookup.get("day")),
      month: Number(lookup.get("month")),
      dayOfWeek: weekday ? weekdayMap[weekday] ?? 0 : 0,
    };
  } catch {
    return null;
  }
}

function cronFieldMatches(
  value: number,
  expression: string,
  min: number,
  max: number,
): boolean {
  const tokens = expression.split(",");
  return tokens.some((token) => cronTokenMatches(value, token.trim(), min, max));
}

function cronTokenMatches(
  value: number,
  token: string,
  min: number,
  max: number,
): boolean {
  if (token === "*") return true;
  const [base, stepPart] = token.split("/");
  const step = stepPart ? Number(stepPart) : 1;
  if (!Number.isFinite(step) || step < 1) return false;

  if (base === "*") {
    return (value - min) % step === 0;
  }

  if (base.includes("-")) {
    const [startRaw, endRaw] = base.split("-");
    const start = normalizeCronValue(startRaw, min, max);
    const end = normalizeCronValue(endRaw, min, max);
    if (start === null || end === null || start > end) return false;
    return value >= start && value <= end && (value - start) % step === 0;
  }

  const num = normalizeCronValue(base, min, max);
  if (num === null) return false;
  return value === num;
}

function normalizeCronValue(
  value: string,
  min: number,
  max: number,
): number | null {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const normalized = parsed === 7 && min === 0 && max === 6 ? 0 : parsed;
  if (normalized < min || normalized > max) return null;
  return normalized;
}
