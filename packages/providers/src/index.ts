import type { EmbedRequest, Embedding, ModelChunk, ModelProvider, ModelRequest, ModelResponse } from "@agentic/core";
import type { ToolCall } from "@agentic/core";

type WorkersAiBinding = {
  run(
    model: string,
    input: unknown,
    options?: {
      gateway?: { id: string };
      extraHeaders?: Record<string, string>;
    },
  ): Promise<unknown>;
  aiGatewayLogId?: string | null;
};

export class WorkersAiProvider implements ModelProvider {
  constructor(
    private readonly ai: WorkersAiBinding,
    private readonly gatewayId?: string,
    private readonly sessionAffinityKey?: string,
  ) {}

  async complete(input: ModelRequest): Promise<ModelResponse> {
    const settings = sanitizeGenerationSettings(input.settings ?? {});
    const result = await this.ai.run(
      input.model,
      {
        messages: input.messages.map((message) => ({
          role: message.role,
          content: String(message.content),
        })),
        ...settings,
      },
      this.buildRunOptions(),
    );

    const content = extractText(result);
    return {
      content,
      toolCalls: extractToolCalls(result),
      usage: extractUsage(result),
      gatewayLogId: this.gatewayId && this.ai.aiGatewayLogId ? this.ai.aiGatewayLogId : undefined
    };
  }

  async *stream(input: ModelRequest): AsyncIterable<ModelChunk> {
    const settings = sanitizeGenerationSettings(input.settings ?? {});
    const result = await this.ai.run(
      input.model,
      {
        messages: input.messages.map((message) => ({
          role: message.role,
          content: String(message.content),
        })),
        ...settings,
        stream: true,
      },
      this.buildRunOptions(),
    );

    const stream = normalizeReadableStream(result);
    if (!stream) {
      const fallback = await this.complete(input);
      yield { content: fallback.content, done: true };
      return;
    }

    yield* readWorkersAiStream(stream);
  }

  async embed(input: EmbedRequest): Promise<Embedding[]> {
    const model = input.model ?? "@cf/baai/bge-base-en-v1.5";
    const result = await this.ai.run(
      model,
      { text: input.input },
      this.buildRunOptions(),
    );
    const vectors = extractEmbeddings(result);
    return vectors.map((values, index) => ({
      id: crypto.randomUUID(),
      values,
      metadata: { sourceIndex: index }
    }));
  }

  private buildRunOptions(): {
    gateway?: { id: string };
    extraHeaders?: Record<string, string>;
  } | undefined {
    if (!this.gatewayId && !this.sessionAffinityKey) return undefined;
    return {
      ...(this.gatewayId ? { gateway: { id: this.gatewayId } } : {}),
      ...(this.sessionAffinityKey
        ? {
            extraHeaders: {
              "x-session-affinity": this.sessionAffinityKey,
            },
          }
        : {}),
    };
  }
}

export class ExternalHttpModelProvider implements ModelProvider {
  constructor(
    private readonly endpoint: string,
    private readonly apiKey: string,
    private readonly provider: string
  ) {}

  async complete(input: ModelRequest): Promise<ModelResponse> {
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
        "x-agentic-provider": this.provider
      },
      body: JSON.stringify(input)
    });

    if (!response.ok) {
      throw new Error(`Model provider ${this.provider} failed with ${response.status}`);
    }

    const data = await response.json<Record<string, unknown>>();
    return {
      content: typeof data.content === "string" ? data.content : JSON.stringify(data),
      usage: typeof data.usage === "object" && data.usage ? data.usage as ModelResponse["usage"] : undefined,
      toolCalls: extractToolCalls(data)
    };
  }
}

export type VectorSearchInput = {
  workspaceId: string;
  values: number[];
  topK: number;
  filter?: Record<string, unknown>;
};

export type VectorSearchResult = {
  id: string;
  score: number;
  metadata?: Record<string, unknown>;
};

export interface VectorStore {
  upsert(vectors: Embedding[]): Promise<void>;
  search(input: VectorSearchInput): Promise<VectorSearchResult[]>;
}

export class VectorizeStore implements VectorStore {
  constructor(private readonly index: VectorizeIndex) {}

  async upsert(vectors: Embedding[]): Promise<void> {
    await this.index.upsert(vectors.map(vector => ({
      id: vector.id,
      values: vector.values,
      metadata: sanitizeVectorMetadata(vector.metadata)
    })));
  }

  async search(input: VectorSearchInput): Promise<VectorSearchResult[]> {
    const result = await this.index.query(input.values, {
      topK: input.topK,
      filter: sanitizeVectorFilter({
        workspace_id: input.workspaceId,
        ...(input.filter ?? {})
      }),
      returnMetadata: true
    });
    return (result.matches ?? []).map(match => ({
      id: match.id,
      score: match.score,
      metadata: match.metadata
    }));
  }
}

function sanitizeVectorMetadata(metadata: Record<string, unknown> | undefined): Record<string, VectorizeVectorMetadata> | undefined {
  if (!metadata) return undefined;
  const sanitized: Record<string, VectorizeVectorMetadata> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function sanitizeVectorFilter(metadata: Record<string, unknown>): VectorizeVectorMetadataFilter {
  const sanitized: VectorizeVectorMetadataFilter = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function extractText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";
  const record = result as Record<string, unknown>;
  if (typeof record.response === "string") return record.response;
  if (typeof record.result === "string") return record.result;
  const responseText = extractTextFromContainer(record.response);
  if (responseText) return responseText;
  const resultText = extractTextFromContainer(record.result);
  if (resultText) return resultText;
  if (typeof record.content === "string") return record.content;
  return JSON.stringify(result);
}

function extractToolCalls(result: unknown): ToolCall[] | undefined {
  if (!result || typeof result !== "object") return undefined;
  const record = result as Record<string, unknown>;
  return (
    extractToolCallsFromContainer(record) ??
    extractToolCallsFromContainer(record.response) ??
    extractToolCallsFromContainer(record.result)
  );
}

function extractTextFromContainer(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  if (typeof record.text === "string") return record.text;
  if (typeof record.content === "string") return record.content;
  if (typeof record.response === "string") return record.response;
  return "";
}

function extractToolCallsFromContainer(value: unknown): ToolCall[] | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const raw = record.toolCalls ?? record.tool_calls;
  if (!Array.isArray(raw)) return undefined;
  const toolCalls: ToolCall[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const call = item as Record<string, unknown>;
    const name = typeof call.name === "string" ? call.name : typeof call.tool === "string" ? call.tool : "";
    if (!name) continue;
    toolCalls.push({
      name,
      input: call.input ?? call.arguments ?? call.args ?? {},
    });
  }
  return toolCalls.length > 0 ? toolCalls : undefined;
}

function extractUsage(result: unknown): ModelResponse["usage"] {
  if (!result || typeof result !== "object") return undefined;
  const record = result as Record<string, unknown>;
  const raw = record.usage;
  if (!raw || typeof raw !== "object") return undefined;
  const usage = raw as Record<string, unknown>;
  const inputTokens = toNumber(usage.inputTokens ?? usage.promptTokens ?? usage.input_tokens ?? usage.prompt_tokens);
  const outputTokens = toNumber(usage.outputTokens ?? usage.completionTokens ?? usage.output_tokens ?? usage.completion_tokens);
  const totalTokens = toNumber(usage.totalTokens ?? usage.total_tokens);
  const costUsd = toNumber(usage.costUsd ?? usage.cost_usd);
  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined && costUsd === undefined) {
    return undefined;
  }
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    costUsd
  };
}

function normalizeReadableStream(value: unknown): ReadableStream<Uint8Array> | null {
  if (value instanceof ReadableStream) return value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const body = record.body;
    if (body instanceof ReadableStream) return body;
  }
  return null;
}

async function* readWorkersAiStream(stream: ReadableStream<Uint8Array>): AsyncIterable<ModelChunk> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (buffer.trim()) {
          yield* emitWorkersAiStreamEvent(buffer);
        }
        yield { done: true };
        return;
      }

      buffer += decoder.decode(value, { stream: true });
      let splitIndex = buffer.indexOf("\n\n");
      while (splitIndex >= 0) {
        const event = buffer.slice(0, splitIndex);
        buffer = buffer.slice(splitIndex + 2);
        yield* emitWorkersAiStreamEvent(event);
        splitIndex = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function* emitWorkersAiStreamEvent(event: string): Generator<ModelChunk> {
  const lines = event
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return;

  const data = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (!data) return;
  if (data === "[DONE]") {
    yield { done: true };
    return;
  }

  const parsed = parseStreamEventJson(data);
  const content =
    extractStreamText(parsed) ||
    (typeof parsed === "string" ? parsed : "");
  if (content) {
    yield { content };
  }
}

function parseStreamEventJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

function extractStreamText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";
  const record = result as Record<string, unknown>;
  const choices = record.choices;
  if (Array.isArray(choices)) {
    for (const choice of choices) {
      if (!choice || typeof choice !== "object") continue;
      const message = (choice as Record<string, unknown>).message;
      const delta = (choice as Record<string, unknown>).delta;
      const text =
        extractTextFromContainer(message) ||
        extractTextFromContainer(delta) ||
        (typeof (choice as Record<string, unknown>).text === "string"
          ? String((choice as Record<string, unknown>).text)
          : "");
      if (text) return text;
    }
  }
  if (typeof record.response === "string") return record.response;
  if (typeof record.content === "string") return record.content;
  return extractTextFromContainer(record.response) || extractTextFromContainer(record.result);
}

function sanitizeGenerationSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const blocked = new Set(["prompt", "messages", "stream"]);
  return Object.fromEntries(Object.entries(settings).filter(([key]) => !blocked.has(key)));
}

function extractEmbeddings(result: unknown): number[][] {
  if (!result || typeof result !== "object") return [];
  const record = result as Record<string, unknown>;
  const data = record.data;
  if (Array.isArray(data)) {
    return data
      .map(item => typeof item === "object" && item && Array.isArray((item as Record<string, unknown>).embedding)
        ? (item as { embedding: number[] }).embedding
        : Array.isArray(item) ? item as number[] : undefined)
      .filter((item): item is number[] => Boolean(item));
  }
  if (Array.isArray(record.embeddings)) return record.embeddings as number[][];
  return [];
}

function toNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
