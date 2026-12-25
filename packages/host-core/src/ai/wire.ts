/**
 * A call to a model as each provider wants it. `crates/sf-ai/src/wire.rs` holds the same rules
 * for the Rust host; `fixtures/ai` keeps both in step.
 */
import type { AiApi, AiGenerateArgs, AiMessage } from "@stackforge/contracts/host-api";

import { fromBase64, fromUtf8 } from "../bytes.ts";

/** Who serves the call. */
export interface AiTarget {
  api: Exclude<AiApi, "simulated">;
  /** Null: the provider's own address. */
  url: string | null;
  key: string | null;
  /** The provider's own name of the model. */
  model: string;
}

export interface WireRequest {
  url: string;
  headers: Record<string, string>;
  body: Json;
}

type Json = Record<string, unknown>;
type Part = AiMessage["content"][number];
type FilePart = Extract<Part, { type: "file" }>;

const HOME: Partial<Record<AiApi, string>> = {
  anthropic: "https://api.anthropic.com/v1",
  openai: "https://api.openai.com/v1",
  mistral: "https://api.mistral.ai/v1",
};

/** The request a provider gets, always asked for a stream. */
export function wireRequest(target: AiTarget, args: AiGenerateArgs): WireRequest {
  const base = (target.url ?? HOME[target.api] ?? "").replace(/\/+$/, "");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (target.api === "anthropic") {
    headers["anthropic-version"] = "2026-10-21";
    if (target.key !== null) headers["x-api-key"] = target.key;
    return { url: `${base}/messages`, headers, body: anthropic(target.model, args) };
  }
  if (target.key !== null) headers.authorization = `Bearer ${target.key}`;
  return { url: `${base}/chat/completions`, headers, body: chat(target, args) };
}

/** A tool's answer as the text a model reads. */
const said = (output: unknown): string =>
  typeof output === "string" ? output : JSON.stringify(output);

const textOf = (message: { content: readonly { text: string }[] }): string =>
  message.content.map((part) => part.text).join("\n\n");

// --- Anthropic ---

function anthropic(model: string, args: AiGenerateArgs): Json {
  // The instructions the conversation starts with; a later one stays where it was said, so that
  // what the model already read never changes.
  const first = args.messages.findIndex((m) => m.role !== "system");
  const start = first === -1 ? args.messages.length : first;
  const system = args.messages
    .slice(0, start)
    .flatMap((m) => (m.role === "system" ? [textOf(m)] : []))
    .join("\n\n");
  const messages: { role: string; content: unknown[] }[] = [];
  for (const message of args.messages.slice(start)) {
    const role = message.role === "tool" ? "user" : message.role;
    const content = message.content.flatMap(anthropicPart);
    if (content.length === 0) continue;
    const last = messages.at(-1);
    if (last?.role === role) last.content.push(...content);
    else messages.push({ role, content });
  }
  const answered = args.messages.some((m) => m.role === "assistant");
  const config = {
    ...(args.output === undefined
      ? {}
      : { format: { type: "json_schema", schema: args.output.schema } }),
    ...(args.effort === undefined ? {} : { effort: args.effort }),
  };
  return {
    model,
    max_tokens: args.max_output,
    stream: true,
    ...(system === "" ? {} : { system }),
    messages,
    ...(args.tools.length === 0
      ? {}
      : {
          tools: args.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.input,
            ...(tool.strict ? { strict: true } : {}),
          })),
        }),
    ...(Object.keys(config).length === 0 ? {} : { output_config: config }),
    // A conversation that goes on is read again at each turn: worth keeping from the second.
    ...(answered ? { cache_control: { type: "ephemeral" } } : {}),
  };
}

function anthropicPart(part: Part): unknown[] {
  switch (part.type) {
    case "text":
      return part.text === "" ? [] : [{ type: "text", text: part.text }];
    case "reasoning":
      return ownThinking(part.opaque);
    case "tool_call":
      return [{ type: "tool_use", id: part.id, name: part.name, input: part.input }];
    case "tool_result":
      return [
        {
          type: "tool_result",
          tool_use_id: part.id,
          content: said(part.output),
          ...(part.error === true ? { is_error: true } : {}),
        },
      ];
    case "file": {
      const { media_type, data } = part;
      if (media_type.startsWith("image/"))
        return [{ type: "image", source: { type: "base64", media_type, data } }];
      const source =
        media_type === "application/pdf"
          ? { type: "base64", media_type, data }
          : { type: "text", media_type: "text/plain", data: fromUtf8(fromBase64(data)) };
      return [
        { type: "document", source, ...(part.name === undefined ? {} : { title: part.name }) },
      ];
    }
  }
}

/** What Anthropic said of its thinking, as it wants it back; nothing for another provider's. */
function ownThinking(opaque: unknown): unknown[] {
  const { api, block } = (opaque ?? {}) as { api?: unknown; block?: { type?: unknown } };
  return api === "anthropic" && (block?.type === "thinking" || block?.type === "redacted_thinking")
    ? [block]
    : [];
}

// --- OpenAI's chat completions, and who speaks it ---

function chat({ api, model }: AiTarget, args: AiGenerateArgs): Json {
  const callId = api === "mistral" ? mistralIds(args.messages) : (id: string) => id;
  return {
    model,
    stream: true,
    ...(api === "mistral" ? {} : { stream_options: { include_usage: true } }),
    [api === "openai" ? "max_completion_tokens" : "max_tokens"]: args.max_output,
    ...(api === "openai" ? { store: false } : {}),
    messages: args.messages.flatMap((m) => chatMessages(api, m, callId)),
    ...(args.tools.length === 0
      ? {}
      : {
          tools: args.tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.input,
              ...(tool.strict ? { strict: true } : {}),
            },
          })),
        }),
    ...(args.output === undefined
      ? {}
      : {
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "answer",
              schema: args.output.schema,
              strict: args.output.strict,
            },
          },
        }),
    ...(args.effort === undefined ? {} : { reasoning_effort: args.effort }),
  };
}

function chatMessages(api: AiApi, message: AiMessage, callId: (id: string) => string): Json[] {
  switch (message.role) {
    case "system":
      return [{ role: "system", content: textOf(message) }];
    case "user": {
      const plain = message.content.every((part) => part.type === "text");
      const content = message.content.map((part) =>
        part.type === "text" ? { type: "text", text: part.text } : chatFile(api, part),
      );
      return [
        {
          role: "user",
          content: plain ? textOf(message as { content: { text: string }[] }) : content,
        },
      ];
    }
    case "tool":
      return message.content.map((part) => ({
        role: "tool",
        tool_call_id: callId(part.id),
        // Only Mistral reads the name here.
        ...(api === "mistral" ? { name: part.name } : {}),
        content: part.error === true ? `Error: ${said(part.output)}` : said(part.output),
      }));
    case "assistant": {
      const text = message.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
      const calls = message.content.flatMap((p) =>
        p.type === "tool_call"
          ? [
              {
                id: callId(p.id),
                type: "function",
                function: { name: p.name, arguments: JSON.stringify(p.input) },
              },
            ]
          : [],
      );
      if (text === "" && calls.length === 0) return [];
      return [
        {
          role: "assistant",
          content: text === "" ? null : text,
          ...(calls.length === 0 ? {} : { tool_calls: calls }),
        },
      ];
    }
  }
}

function chatFile(api: AiApi, part: FilePart): Json {
  const address = `data:${part.media_type};base64,${part.data}`;
  if (part.media_type.startsWith("image/"))
    return { type: "image_url", image_url: { url: address } };
  if (part.media_type !== "application/pdf")
    return { type: "text", text: fromUtf8(fromBase64(part.data)) };
  return api === "mistral"
    ? { type: "document_url", document_url: address }
    : { type: "file", file: { filename: part.name ?? "document.pdf", file_data: address } };
}

/**
 * Mistral takes ids of nine letters and digits only: one made by another provider gets a number
 * of its own, the same each time the conversation is sent.
 */
function mistralIds(messages: readonly AiMessage[]): (id: string) => string {
  const ids = new Map<string, string>();
  for (const message of messages)
    for (const part of message.content)
      if ((part.type === "tool_call" || part.type === "tool_result") && !ids.has(part.id))
        ids.set(
          part.id,
          /^[a-zA-Z0-9]{9}$/.test(part.id) ? part.id : `call${String(ids.size).padStart(5, "0")}`,
        );
  return (id) => ids.get(id) ?? id;
}
