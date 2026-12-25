import { z } from "zod";

import prices from "./ai-prices.json" with { type: "json" };
import { Base64, ResourceName } from "./values.ts";

/*
 * AI for apps (`ai.*`): one call to a model, whoever serves it. An app names a model by the name
 * its Organization gave it (`fast`), never a provider nor a key: the host keeps the keys, checks
 * the budgets and translates the call for each provider.
 */

export const AI_LIMITS = {
  messages: 2000,
  tools: 128,
  /** The whole call as JSON, files included (base64). */
  call_bytes: 25_165_824,
  max_output: 128_000,
  default_output: 16_000,
  sources: 20,
  models: 50,
  /** How long an answer may take, whole or in a stream. */
  timeout_ms: 240_000,
  stream_timeout_ms: 900_000,
  /** How long the same `key` gives the same answer. */
  key_seconds: 86_400,
} as const;

/** The name of a model in the Organization: `fast`, `smart`, `contracts`. */
const AiModelName = ResourceName;

const Text = z.strictObject({ type: z.literal("text"), text: z.string() });
/**
 * What the model thought before it answered. `opaque` belongs to the provider: an app sends the
 * part back unchanged with the conversation, and a host leaves it out for another provider.
 */
const Reasoning = z.strictObject({
  type: z.literal("reasoning"),
  text: z.string(),
  opaque: z.json().optional(),
});
/** An image, a PDF or a text file, its bytes in the call. */
const File = z.strictObject({
  type: z.literal("file"),
  media_type: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/),
  data: Base64,
  name: z.string().min(1).max(255).optional(),
});
const ToolName = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const ToolCallId = z.string().min(1).max(256);
export const AiToolCall = z.strictObject({
  type: z.literal("tool_call"),
  id: ToolCallId,
  name: ToolName,
  input: z.json(),
});
const ToolResult = z.strictObject({
  type: z.literal("tool_result"),
  /** The `id` of the call it answers. */
  id: ToolCallId,
  name: ToolName,
  output: z.json(),
  /** The tool failed, and `output` says how. */
  error: z.boolean().optional(),
});

const AssistantPart = z.discriminatedUnion("type", [Text, Reasoning, AiToolCall]);
export type AiPart = z.infer<typeof AssistantPart>;

/** What each role may hold is in its schema: no host has to guess what to do with the rest. */
export const AiMessage = z.discriminatedUnion("role", [
  z.strictObject({ role: z.literal("system"), content: z.array(Text).min(1) }),
  z.strictObject({
    role: z.literal("user"),
    content: z.array(z.discriminatedUnion("type", [Text, File])).min(1),
  }),
  z.strictObject({ role: z.literal("assistant"), content: z.array(AssistantPart).min(1) }),
  z.strictObject({ role: z.literal("tool"), content: z.array(ToolResult).min(1) }),
]);
export type AiMessage = z.infer<typeof AiMessage>;

const JsonSchema = z.record(z.string(), z.json());

export const AiGenerateArgs = z.strictObject({
  model: AiModelName,
  messages: z.array(AiMessage).min(1).max(AI_LIMITS.messages),
  tools: z
    .array(
      z.strictObject({
        name: ToolName,
        description: z.string().max(8192),
        input: JsonSchema,
        /** The provider holds the model to the schema, which must then fit what it supports. */
        strict: z.boolean().default(false),
      }),
    )
    .max(AI_LIMITS.tools)
    .default([]),
  /** The answer is one JSON text that follows this schema. */
  output: z.strictObject({ schema: JsonSchema, strict: z.boolean().default(false) }).optional(),
  max_output: z.int().min(1).max(AI_LIMITS.max_output).default(AI_LIMITS.default_output),
  /** How much the model thinks. Absent: what the model does by itself. */
  effort: z.enum(["low", "medium", "high"]).optional(),
  /** The same key gives the same answer for 24 hours, paid once: a retried job asks again safely. */
  key: z.string().min(1).max(256).optional(),
});
export type AiGenerateArgs = z.output<typeof AiGenerateArgs>;

const Count = z.int().nonnegative();

export const AiUsage = z.strictObject({
  /** Every token read, those of the cache included. */
  input: Count,
  output: Count,
  /** Of `input`: read from the provider's cache, and written to it. */
  cached: Count,
  written: Count,
  /** In millionths of a US dollar; null when the price of the model is not known. */
  cost_micros: Count.nullable(),
});
export type AiUsage = z.infer<typeof AiUsage>;

export const AiGenerateResult = z.strictObject({
  message: z.strictObject({ role: z.literal("assistant"), content: z.array(AssistantPart) }),
  /** `length`: cut at `max_output`. `refused`: the model or its provider declined to answer. */
  reason: z.enum(["stop", "length", "tool_calls", "refused"]),
  /** The provider's own name of the model that answered. */
  model: z.string(),
  usage: AiUsage,
  /** The answer of an earlier call with the same `key`: nothing was paid. */
  repeated: z.boolean(),
});
export type AiGenerateResult = z.infer<typeof AiGenerateResult>;

/**
 * What a stream gives while the model answers, one JSON object per line, before its last line
 * `{ "type": "reply", "reply": <HostReply> }`. Only the reply says that the answer is whole: an
 * app runs a tool call once it has it.
 */
export const AiEvent = z.discriminatedUnion("type", [
  Text,
  z.strictObject({ type: z.literal("reasoning"), text: z.string() }),
  AiToolCall,
]);
export type AiEvent = z.infer<typeof AiEvent>;

/**
 * Who serves a source: a provider's API, any server that speaks OpenAI's chat completions
 * (`compatible`: Ollama, vLLM), or nobody (`simulated`: the host makes up the answer, to try an
 * app without a key).
 */
export const AiApi = z.enum(["anthropic", "openai", "mistral", "compatible", "simulated"]);
export type AiApi = z.infer<typeof AiApi>;

const Rate = {
  input: Count,
  output: Count,
  cached: Count,
  /** Writing to the cache; absent, the price of `input`. */
  cache_write: Count.optional(),
};
/** In millionths of a US dollar per million tokens: 4 USD is 4 000 000. */
export const AiPrice = z.strictObject({
  ...Rate,
  /** The price of a whole call whose input is longer than `tokens`. */
  above: z.strictObject({ tokens: Count, ...Rate }).optional(),
});
export type AiPrice = z.infer<typeof AiPrice>;

/**
 * The prices Stackforge knows, by provider then model, read from their price pages on
 * `ai-prices.json`'s `read_at`. An Organization with other prices gives its own.
 */
export const AI_PRICES: Partial<Record<AiApi, Record<string, AiPrice>>> = prices.prices;

/** What a calendar month (UTC) may use. Absent or null: no limit. */
export const AiLimit = z.strictObject({
  cost_micros: Count.nullable().optional(),
  tokens: Count.nullable().optional(),
});
export type AiLimit = z.infer<typeof AiLimit>;

const AiAppId = z.string().min(1).max(256);
const AiBudgets = z.strictObject({
  organization: AiLimit.optional(),
  /** Each app, unless `apps` gives it its own limit. */
  app: AiLimit.optional(),
  person: AiLimit.optional(),
  apps: z.record(AiAppId, AiLimit).optional(),
});

const Source = {
  id: ResourceName,
  api: AiApi,
  /** Where the API answers. Null: the provider's own address; `compatible` needs one. */
  url: z.url().max(2048).nullable().default(null),
  /** The Organization says that this source keeps its data in the European Union. */
  europe: z.boolean().default(false),
};
const Model = {
  name: AiModelName,
  source: ResourceName,
  /** The provider's own name (`claude-opus-5-6`). */
  model: z.string().min(1).max(256),
  /** Null: the price Stackforge knows, when the source is the provider itself. */
  price: AiPrice.nullable().default(null),
};

export const AiSettingsPatch = z.strictObject({
  enabled: z.boolean().optional(),
  /** Every source. One without `key` keeps the key it has; one left out loses it. */
  sources: z
    .array(z.strictObject({ ...Source, key: z.string().min(1).max(16_384).nullable().optional() }))
    .max(AI_LIMITS.sources)
    .optional(),
  models: z.array(z.strictObject(Model)).max(AI_LIMITS.models).optional(),
  budgets: AiBudgets.optional(),
  /** Refuses every model whose source is not `europe`. */
  europe_only: z.boolean().optional(),
});
export type AiSettingsPatch = z.input<typeof AiSettingsPatch>;

export const AiSettings = z.strictObject({
  enabled: z.boolean(),
  sources: z.array(z.strictObject({ ...Source, key_set: z.boolean() })),
  /** `known_price`: the price in use, the Organization's or the one Stackforge knows. */
  models: z.array(z.strictObject({ ...Model, known_price: AiPrice.nullable() })),
  budgets: AiBudgets,
  europe_only: z.boolean(),
});
export type AiSettings = z.output<typeof AiSettings>;

export const AiModelInfo = z.strictObject({
  name: AiModelName,
  model: z.string(),
  source: ResourceName,
  europe: z.boolean(),
});
export type AiModelInfo = z.infer<typeof AiModelInfo>;

const Sum = {
  calls: Count,
  input: Count,
  output: Count,
  cached: Count,
  cost_micros: Count,
};
/** `YYYY-MM`, in UTC. */
export const AiMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const AiUsageReport = z.strictObject({
  month: AiMonth,
  total: z.strictObject(Sum),
  by_app: z.array(z.strictObject({ app: z.string(), ...Sum })),
  /** `person` is null for the calls of jobs. */
  by_person: z.array(z.strictObject({ person: z.string().nullable(), ...Sum })),
  by_model: z.array(z.strictObject({ model: z.string(), ...Sum })),
});
export type AiUsageReport = z.infer<typeof AiUsageReport>;
