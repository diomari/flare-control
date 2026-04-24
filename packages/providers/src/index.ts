import type { EmbedRequest, Embedding, ModelProvider, ModelRequest, ModelResponse } from "@agentic/core";

type WorkersAiBinding = {
  run(model: string, input: unknown): Promise<unknown>;
};

export class WorkersAiProvider implements ModelProvider {
  constructor(private readonly ai: WorkersAiBinding) {}

  async complete(input: ModelRequest): Promise<ModelResponse> {
    const settings = sanitizeGenerationSettings(input.settings ?? {});
    const result = await this.ai.run(input.model, {
      messages: input.messages.map(message => ({
        role: message.role,
        content: String(message.content)
      })),
      ...settings
    });

    const content = extractText(result);
    return { content };
  }

  async embed(input: EmbedRequest): Promise<Embedding[]> {
    const model = input.model ?? "@cf/baai/bge-base-en-v1.5";
    const result = await this.ai.run(model, { text: input.input });
    const vectors = extractEmbeddings(result);
    return vectors.map((values, index) => ({
      id: crypto.randomUUID(),
      values,
      metadata: { sourceIndex: index }
    }));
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
      usage: typeof data.usage === "object" && data.usage ? data.usage as ModelResponse["usage"] : undefined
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
  if (typeof record.content === "string") return record.content;
  return JSON.stringify(result);
}

function sanitizeGenerationSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const blocked = new Set(["prompt", "messages"]);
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
