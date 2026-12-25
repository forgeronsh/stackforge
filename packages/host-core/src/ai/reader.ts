/**
 * A provider's stream, read as it comes: what to pass on, and the whole answer at the end.
 * `crates/sf-ai/src/reader.rs` holds the same rules for the Rust host; `fixtures/ai` keeps both
 * in step.
 */
import type { AiApi, AiEvent, AiGenerateResult, AiPart } from "@stackforge/contracts/host-api";

/** Tokens as the provider counts them; null while it has said nothing. */
export interface Tokens {
  input: number;
  output: number;
  cached: number;
  written: number;
}

export interface Answer {
  content: AiPart[];
  /** Null: the stream stopped before the model did. */
  reason: AiGenerateResult["reason"] | null;
  /** What the provider says went wrong, in its words; the content is then worth nothing. */
  failure: string | null;
  tokens: Tokens | null;
  /** What was written, tool calls and thinking included, for when the provider gives no count. */
  characters: number;
}

type Emit = (event: AiEvent) => void;
type Json = Record<string, unknown>;

const object = (value: unknown): Json =>
  typeof value === "object" && value !== null ? (value as Json) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number | null =>
  typeof value === "number" && value >= 0 ? Math.floor(value) : null;

/** A block or a tool call being written. */
interface Open {
  kind: "text" | "reasoning" | "tool_call" | "other";
  text: string;
  id: string;
  name: string;
  /** Anthropic's own block, kept for a reasoning part. */
  block: Json;
}

export class AnswerReader {
  readonly #api: AiApi;
  readonly #emit: Emit;
  #line = "";
  readonly #parts = new Map<string, Open>();
  /** A tool call was not whole JSON: fine for an answer cut at its length, a failure otherwise. */
  #broken = false;
  readonly #answer: Answer = {
    content: [],
    reason: null,
    failure: null,
    tokens: null,
    characters: 0,
  };

  constructor(api: AiApi, emit: Emit) {
    this.#api = api;
    this.#emit = emit;
  }

  /** Takes the next piece of the stream, cut anywhere. */
  push(chunk: string): void {
    this.#line += chunk;
    let end = this.#line.indexOf("\n");
    while (end !== -1) {
      this.#read(this.#line.slice(0, end));
      this.#line = this.#line.slice(end + 1);
      end = this.#line.indexOf("\n");
    }
  }

  /** The stream is over: the answer it gave. */
  end(): Answer {
    this.#read(this.#line);
    this.#line = "";
    for (const key of this.#parts.keys()) this.#close(key);
    const { reason } = this.#answer;
    if (this.#broken && (reason === "tool_calls" || reason === "stop"))
      this.#answer.failure ??= "The model wrote a tool call that is not JSON.";
    if (this.#answer.failure !== null) this.#answer.content = [];
    return this.#answer;
  }

  #read(line: string): void {
    if (!line.startsWith("data:")) return;
    let data: Json;
    try {
      data = object(JSON.parse(line.slice(5)));
    } catch {
      return; // `[DONE]`, and nothing else of use.
    }
    if (data.error !== undefined && data.error !== null) {
      this.#answer.failure = text(object(data.error).message) || "The provider failed.";
      return;
    }
    if (this.#api === "anthropic") this.#anthropic(data);
    else this.#chat(data);
  }

  #open(key: string, kind: Open["kind"]): Open {
    const known = this.#parts.get(key);
    if (known !== undefined) return known;
    const part: Open = { kind, text: "", id: "", name: "", block: {} };
    this.#parts.set(key, part);
    return part;
  }

  #write(part: Open, added: string): void {
    if (added === "") return;
    part.text += added;
    this.#answer.characters += added.length;
    if (part.kind === "text" || part.kind === "reasoning")
      this.#emit({ type: part.kind, text: added });
  }

  #close(key: string): void {
    const part = this.#parts.get(key);
    if (part === undefined) return;
    this.#parts.delete(key);
    const { content } = this.#answer;
    if (part.kind === "text" && part.text !== "") content.push({ type: "text", text: part.text });
    if (part.kind === "reasoning") {
      const own = this.#api === "anthropic";
      if (own || part.text !== "")
        content.push({
          type: "reasoning",
          text: part.text,
          ...(own ? { opaque: { api: "anthropic", block: part.block } as unknown as string } : {}),
        });
    }
    if (part.kind !== "tool_call") return;
    let input: unknown;
    try {
      input = part.text === "" ? {} : JSON.parse(part.text);
    } catch {
      this.#broken = true;
      return;
    }
    const call = {
      type: "tool_call" as const,
      id: part.id,
      name: part.name,
      input: input as string,
    };
    content.push(call);
    this.#emit(call);
  }

  // --- Anthropic ---

  #anthropic(data: Json): void {
    const key = String(data.index);
    switch (data.type) {
      case "message_start":
        this.#anthropicUsage(object(object(data.message).usage));
        return;
      case "content_block_start": {
        const block = object(data.content_block);
        const kinds: Record<string, Open["kind"]> = {
          text: "text",
          thinking: "reasoning",
          redacted_thinking: "reasoning",
          tool_use: "tool_call",
        };
        const part = this.#open(key, kinds[text(block.type)] ?? "other");
        part.block = block;
        part.id = text(block.id);
        part.name = text(block.name);
        this.#write(part, text(block.text) || text(block.thinking));
        return;
      }
      case "content_block_delta": {
        const part = this.#parts.get(key);
        const delta = object(data.delta);
        if (part === undefined) return;
        this.#write(part, text(delta.text) || text(delta.thinking) || text(delta.partial_json));
        if (part.kind === "reasoning" && part.block.type === "thinking")
          part.block = {
            ...part.block,
            thinking: part.text,
            signature: text(part.block.signature) + text(delta.signature),
          };
        return;
      }
      case "content_block_stop":
        this.#close(key);
        return;
      case "message_delta": {
        this.#anthropicUsage(object(data.usage));
        const reason = text(object(data.delta).stop_reason);
        if (reason === "schema_enforcement_failed")
          this.#answer.failure = "The model could not follow the schema of the answer.";
        else if (reason !== "")
          this.#answer.reason =
            reason === "max_tokens" || reason === "model_context_window_exceeded"
              ? "length"
              : reason === "tool_use"
                ? "tool_calls"
                : reason === "refusal"
                  ? "refused"
                  : "stop";
        return;
      }
    }
  }

  /** Anthropic counts apart what came from the cache or went to it. */
  #anthropicUsage(usage: Json): void {
    const before = this.#answer.tokens ?? { input: 0, output: 0, cached: 0, written: 0 };
    const cached = count(usage.cache_read_input_tokens) ?? before.cached;
    const written = count(usage.cache_creation_input_tokens) ?? before.written;
    const fresh = count(usage.input_tokens) ?? before.input - before.cached - before.written;
    this.#answer.tokens = {
      input: fresh + cached + written,
      output: count(usage.output_tokens) ?? before.output,
      cached,
      written,
    };
  }

  // --- OpenAI's chat completions, and who speaks it ---

  #chat(data: Json): void {
    const usage = object(data.usage);
    const input = count(usage.prompt_tokens);
    if (input !== null) {
      const details = object(usage.prompt_tokens_details);
      this.#answer.tokens = {
        input,
        output: count(usage.completion_tokens) ?? 0,
        cached: Math.min(count(details.cached_tokens) ?? 0, input),
        written: Math.min(
          count(details.cache_write_tokens) ?? 0,
          input - Math.min(count(details.cached_tokens) ?? 0, input),
        ),
      };
    }
    const choice = object(list(data.choices)[0]);
    const delta = object(choice.delta);
    const thought = text(delta.reasoning_content) || text(delta.reasoning);
    if (thought !== "") this.#write(this.#open("reasoning", "reasoning"), thought);
    if (typeof delta.content === "string") this.#say(delta.content);
    // Mistral's thinking models write in pieces of either kind.
    for (const piece of list(delta.content).map(object)) {
      if (piece.type === "text") this.#say(text(piece.text));
      if (piece.type === "thinking")
        for (const inner of list(piece.thinking))
          this.#write(this.#open("reasoning", "reasoning"), text(object(inner).text));
    }
    if (text(delta.refusal) !== "") {
      this.#say(text(delta.refusal));
      this.#answer.reason = "refused";
    }
    for (const [at, piece] of list(delta.tool_calls).map(object).entries()) {
      const part = this.#open(`call ${count(piece.index) ?? at}`, "tool_call");
      const called = object(piece.function);
      part.id ||= text(piece.id);
      part.name ||= text(called.name);
      this.#write(
        part,
        typeof called.arguments === "object" && called.arguments !== null
          ? JSON.stringify(called.arguments)
          : text(called.arguments),
      );
    }
    const finish = text(choice.finish_reason);
    if (finish === "") return;
    if (finish === "error") this.#answer.failure = "The provider failed.";
    else if (finish === "length" || finish === "model_length") this.#answer.reason = "length";
    else if (finish === "content_filter") this.#answer.reason = "refused";
    else if (this.#answer.reason === null)
      // Some servers say `stop` after a tool call.
      this.#answer.reason = [...this.#parts.values()].some((p) => p.kind === "tool_call")
        ? "tool_calls"
        : "stop";
    for (const key of this.#parts.keys()) this.#close(key);
  }

  #say(added: string): void {
    if (added !== "") this.#write(this.#open("text", "text"), added);
  }
}
