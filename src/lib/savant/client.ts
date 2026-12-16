import OpenAI from "openai";
import { Agent, fetch as undiciFetch } from "undici";
import type { ChatMessage } from "../ledger/serialize";
import { Scheduler } from "./scheduler";

/**
 * Thin wrapper around SubQ Savant's OpenAI-compatible Chat Completions API.
 * Contract taken from docs/vendor/subq-chat-completions.md:
 * - versioned model id (the `-latest` alias counts in the shared limit pool)
 * - temperature is fixed at 1, so it is never sent
 * - reasoning shares `max_tokens` with the answer and cannot be turned off
 * - `prompt_cache_key` must be the same on every turn of a session
 */

export const SAVANT_MODEL = "subq-savant-1.4";
export const SAVANT_BASE_URL = "https://api.subq.ai/v1";

export type ReasoningEffort = "low" | "high" | "max";

export interface SavantUsage {
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface SavantRequest {
  messages: ChatMessage[];
  /** Estimated input tokens, used for pacing against the rate limits. */
  estimatedInputTokens: number;
  /** Same key for every request of one project, so the prefix can be cached. */
  cacheKey: string;
  effort?: ReasoningEffort;
  maxTokens?: number;
  /** JSON Schema for structured output. */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
  metadata?: Record<string, string>;
  signal?: AbortSignal;
}

export interface SavantResult {
  content: string;
  reasoning: string | null;
  finishReason: string | null;
  toolCalls: OpenAI.Chat.Completions.ChatCompletionMessageToolCall[];
  usage: SavantUsage | null;
  latencyMs: number;
  id: string | null;
}

export class SavantEmptyAnswerError extends Error {
  constructor(public readonly result: SavantResult) {
    super(
      "Savant spent the whole output allowance on reasoning and returned no answer. " +
        "Raise max_tokens or lower the reasoning effort.",
    );
    this.name = "SavantEmptyAnswerError";
  }
}

type RawUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
  completion_tokens_details?: { reasoning_tokens?: number } | null;
};

export function toUsage(raw: RawUsage | null | undefined): SavantUsage | null {
  if (!raw) return null;
  return {
    promptTokens: raw.prompt_tokens ?? 0,
    cachedTokens: raw.prompt_tokens_details?.cached_tokens ?? 0,
    completionTokens: raw.completion_tokens ?? 0,
    reasoningTokens: raw.completion_tokens_details?.reasoning_tokens ?? 0,
    totalTokens: raw.total_tokens ?? 0,
  };
}

const REQUEST_TIMEOUT_MS = 45 * 60 * 1000;

let sharedClient: OpenAI | null = null;
let sharedScheduler: Scheduler | null = null;

export function getClient(): OpenAI {
  if (sharedClient) return sharedClient;
  const apiKey = process.env.SUBQ_API_KEY;
  if (!apiKey) {
    throw new Error("SUBQ_API_KEY is not set. Copy .env.example to .env.local and add your key.");
  }
  sharedClient = new OpenAI({
    apiKey,
    baseURL: SAVANT_BASE_URL,
    // A multi-million-token request can take minutes; pacing and retries are
    // handled by our scheduler, not by the SDK.
    timeout: REQUEST_TIMEOUT_MS,
    maxRetries: 0,
    // Node's built-in fetch gives up after 5 minutes without response headers,
    // whatever the SDK timeout says. A non-streaming request over a large
    // ledger takes longer, so the request goes through a dispatcher that waits.
    fetch: undiciFetch as unknown as typeof fetch,
    fetchOptions: { dispatcher: new Agent({ headersTimeout: REQUEST_TIMEOUT_MS, bodyTimeout: REQUEST_TIMEOUT_MS }) } as NonNullable<ConstructorParameters<typeof OpenAI>[0]>["fetchOptions"],
  });
  return sharedClient;
}

export function getScheduler(): Scheduler {
  sharedScheduler ??= new Scheduler();
  return sharedScheduler;
}

function buildBody(req: SavantRequest, stream: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: SAVANT_MODEL,
    messages: req.messages,
    reasoning_effort: req.effort ?? "high",
    prompt_cache_key: req.cacheKey,
    stream,
  };
  if (req.maxTokens) body.max_tokens = req.maxTokens;
  if (req.metadata) body.metadata = req.metadata;
  if (req.tools?.length) body.tools = req.tools;
  if (req.jsonSchema) {
    body.response_format = {
      type: "json_schema",
      json_schema: { name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: true },
    };
  }
  return body;
}

/**
 * One request, answered in full. Use for agents and the benchmark.
 *
 * The answer is read as a stream and put together here: SubQ closes a
 * connection that stays silent for about five minutes, and a non-streaming
 * request over a large ledger is silent for longer than that.
 */
export async function complete(req: SavantRequest): Promise<SavantResult> {
  const client = getClient();
  return getScheduler().run(req.estimatedInputTokens, async () => {
    const started = Date.now();
    const response = await client.chat.completions.create(
      buildBody(req, true) as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
      { signal: req.signal },
    );
    let content = "";
    let reasoning = "";
    let finishReason: string | null = null;
    let usage: SavantUsage | null = null;
    let id: string | null = null;
    const calls: { id: string; type: "function"; function: { name: string; arguments: string } }[] = [];
    for await (const chunk of response) {
      id ??= chunk.id ?? null;
      if (chunk.usage) usage = toUsage(chunk.usage as RawUsage);
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta as OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta & { reasoning?: string | null };
      if (delta?.reasoning) reasoning += delta.reasoning;
      if (delta?.content) content += delta.content;
      for (const part of delta?.tool_calls ?? []) {
        const call = (calls[part.index] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
        if (part.id) call.id = part.id;
        if (part.function?.name) call.function.name += part.function.name;
        if (part.function?.arguments) call.function.arguments += part.function.arguments;
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }
    if (!finishReason) {
      throw new Error("Savant stream ended before completion; treat the response as failed.");
    }
    const result: SavantResult = {
      content,
      reasoning: reasoning || null,
      finishReason,
      toolCalls: calls.filter(Boolean) as SavantResult["toolCalls"],
      usage,
      latencyMs: Date.now() - started,
      id,
    };
    if (!result.content && result.toolCalls.length === 0) {
      throw new SavantEmptyAnswerError(result);
    }
    return result;
  });
}

export type StreamEvent =
  | { type: "reasoning"; text: string }
  | { type: "content"; text: string }
  | { type: "done"; result: SavantResult };

/**
 * Streaming request for the chat panel. Reasoning deltas arrive before the
 * answer. A stream that ends without a finish reason is treated as failed,
 * because SubQ closes the connection without an error event.
 */
export async function* stream(req: SavantRequest): AsyncGenerator<StreamEvent> {
  const client = getClient();
  const started = Date.now();
  const response = await getScheduler().run(req.estimatedInputTokens, () =>
    client.chat.completions.create(
      buildBody(req, true) as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
      { signal: req.signal },
    ),
  );
  let content = "";
  let reasoning = "";
  let finishReason: string | null = null;
  let usage: SavantUsage | null = null;
  let id: string | null = null;
  for await (const chunk of response) {
    id ??= chunk.id ?? null;
    if (chunk.usage) usage = toUsage(chunk.usage as RawUsage);
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta as { content?: string | null; reasoning?: string | null };
    if (delta?.reasoning) {
      reasoning += delta.reasoning;
      yield { type: "reasoning", text: delta.reasoning };
    }
    if (delta?.content) {
      content += delta.content;
      yield { type: "content", text: delta.content };
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }
  if (!finishReason) {
    throw new Error("Savant stream ended before completion; treat the response as failed.");
  }
  yield {
    type: "done",
    result: {
      content,
      reasoning: reasoning || null,
      finishReason,
      toolCalls: [],
      usage,
      latencyMs: Date.now() - started,
      id,
    },
  };
}
