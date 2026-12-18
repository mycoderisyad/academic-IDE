import OpenAI from "openai";
import { Agent, fetch as undiciFetch } from "undici";
import type { ChatMessage } from "../ledger/serialize";
import { SavantKeyError } from "./key";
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

/** The levels SubQ documents for `reasoning_effort`; reasoning cannot be turned off. */
export type ReasoningEffort = "low" | "high" | "max";

/** The effort a request names, or undefined when it names none (each agent then uses its own). */
export function parseEffort(value: unknown): ReasoningEffort | undefined {
  return value === "low" || value === "high" || value === "max" ? value : undefined;
}

export interface SavantUsage {
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

/** A function call the model asked for, as it is sent back in the next request. */
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

/** The ledger blocks, plus the tool exchange of an agent turn that is still running. */
export type SavantMessage =
  | ChatMessage
  | { role: "assistant"; content: string | null; tool_calls: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface SavantRequest {
  messages: SavantMessage[];
  /** Estimated input tokens, used for pacing against the rate limits. */
  estimatedInputTokens: number;
  /** Same key for every request of one project, so the prefix can be cached. */
  cacheKey: string;
  effort?: ReasoningEffort;
  maxTokens?: number;
  /** JSON Schema for structured output. */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
  /** "none" makes the model answer in text even though tools are declared. */
  toolChoice?: "auto" | "none";
  metadata?: Record<string, string>;
  signal?: AbortSignal;
  /** The author's own SubQ key, see ./key. Without it the server's SUBQ_API_KEY is used. */
  apiKey?: string;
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

/**
 * One client and one scheduler per API key: SubQ counts its rate limits per
 * key, so authors who bring their own key must not pace each other. Entries
 * live in memory only; the oldest is dropped when the map is full.
 */
const MAX_ACCOUNTS = 32;
const accounts = new Map<string, { client: OpenAI; scheduler: Scheduler }>();

/** True when the server has a key of its own, so authors need not bring one. */
export function hasServerKey(): boolean {
  return Boolean(process.env.SUBQ_API_KEY?.trim());
}

/** The author's key when the request carries one, otherwise the server's. */
function account(apiKey?: string): { client: OpenAI; scheduler: Scheduler } {
  const key = apiKey?.trim() || process.env.SUBQ_API_KEY?.trim();
  if (!key) throw new SavantKeyError();
  const known = accounts.get(key);
  if (known) return known;
  if (accounts.size >= MAX_ACCOUNTS) accounts.delete(accounts.keys().next().value!);
  const created = { client: createClient(key), scheduler: new Scheduler() };
  accounts.set(key, created);
  return created;
}

export function getClient(apiKey?: string): OpenAI {
  return account(apiKey).client;
}

export function getScheduler(apiKey?: string): Scheduler {
  return account(apiKey).scheduler;
}

function createClient(apiKey: string): OpenAI {
  return new OpenAI({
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
  if (req.tools?.length && req.toolChoice) body.tool_choice = req.toolChoice;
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
  const { client, scheduler } = account(req.apiKey);
  return scheduler.run(req.estimatedInputTokens, async () => {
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
 * answer; function calls are collected and returned with the result. A stream that ends without a finish reason is treated as failed,
 * because SubQ closes the connection without an error event.
 */
export async function* stream(req: SavantRequest): AsyncGenerator<StreamEvent> {
  const { client, scheduler } = account(req.apiKey);
  const started = Date.now();
  const response = await scheduler.run(req.estimatedInputTokens, () =>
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
  const calls: ToolCall[] = [];
  for await (const chunk of response) {
    id ??= chunk.id ?? null;
    if (chunk.usage) usage = toUsage(chunk.usage as RawUsage);
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta as OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta & { reasoning?: string | null };
    if (delta?.reasoning) {
      reasoning += delta.reasoning;
      yield { type: "reasoning", text: delta.reasoning };
    }
    if (delta?.content) {
      content += delta.content;
      yield { type: "content", text: delta.content };
    }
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
  yield {
    type: "done",
    result: {
      content,
      reasoning: reasoning || null,
      finishReason,
      toolCalls: calls.filter(Boolean) as SavantResult["toolCalls"],
      usage,
      latencyMs: Date.now() - started,
      id,
    },
  };
}
