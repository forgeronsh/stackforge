/**
 * One call to a model, from the app to the provider and back: counted before, tried again when
 * the provider is busy, read as it comes, settled at its real cost whatever happens.
 * `crates/sf-ai/src/gateway.rs` does the same for the Rust host.
 */
import {
  AI_LIMITS,
  hostError,
  type AiEvent,
  type AiGenerateArgs,
  type AiGenerateResult,
  type AiModelInfo,
  type HostError,
} from "@stackforge/contracts/host-api";

import { byteLength } from "../bytes.ts";
import { Failure } from "../database.ts";
import { costOf, estimateInput, type AiRequest, type AiReservation } from "./book.ts";
import { AnswerReader, type Answer, type Tokens } from "./reader.ts";
import { simulated } from "./simulated.ts";
import { wireRequest } from "./wire.ts";

interface AiCall {
  app: string;
  /** Null: a job. */
  person: string | null;
  args: AiGenerateArgs;
}

/** Who listens while the model answers. */
export interface Listener {
  emit(event: AiEvent): void;
  /** Aborted when nobody listens any more: the call stops there. */
  signal?: AbortSignal | undefined;
}

/** How a call ended. Refused before it left, it throws a `Failure` instead. */
export interface AiOutcome {
  answer: { ok: true; result: AiGenerateResult } | { ok: false; error: HostError };
  /** For the audit: the model, the tokens and the cost. */
  details: Record<string, string | number | null>;
}

/** The AI of a host. */
export interface AiService {
  models(): AiModelInfo[] | Promise<AiModelInfo[]>;
  /** Throws a `Failure` to refuse the call (budget, unknown model, nothing set up). */
  generate(call: AiCall, listener?: Listener): Promise<AiOutcome>;
}

/** Where the settings, the keys and the counts are, which may be another server. */
export interface AiLedger {
  models(): AiModelInfo[] | Promise<AiModelInfo[]>;
  reserve(request: AiRequest): Promise<AiReservation>;
  settle(
    id: string,
    real: { input: number; output: number; cached: number; cost: number },
  ): void | Promise<void>;
}

export interface GatewayOptions {
  send(url: string, init: RequestInit): Promise<Response>;
  /** Waits between two tries. */
  sleep?(ms: number): Promise<void>;
}

const RETRIES_MS = [500, 2000];
/** The longest a provider's own `retry-after` is waited for. */
const PATIENCE_MS = 10_000;
const BUSY = new Set([408, 429, 500, 502, 503, 504, 529]);

const NOTHING: Tokens = { input: 0, output: 0, cached: 0, written: 0 };
const failed = (...args: Parameters<typeof hostError>) => new Failure(hostError(...args));

export function aiGateway(ledger: AiLedger, options: GatewayOptions): AiService {
  const sleep =
    options.sleep ??
    ((ms: number) => {
      const { setTimeout } = globalThis as unknown as {
        setTimeout(run: () => void, ms: number): unknown;
      };
      return new Promise<void>((resolve) => void setTimeout(resolve, ms));
    });

  /** Asks the provider, again while it is busy; the response of its answer. */
  async function ask(to: AiReservation, args: AiGenerateArgs, signal: AbortSignal) {
    const { api, url, id } = to.source;
    if (api === "simulated") throw new Error("A simulated source asks nobody.");
    const request = wireRequest({ api, url, key: to.key, model: to.model }, args);
    for (let tries = 0; ; tries += 1) {
      const wait = RETRIES_MS[tries];
      let response: Response;
      try {
        response = await options.send(request.url, {
          method: "POST",
          headers: request.headers,
          body: JSON.stringify(request.body),
          redirect: "manual",
          signal,
        });
      } catch {
        signal.throwIfAborted();
        if (wait === undefined)
          throw failed("unavailable", `The AI source \`${id}\` cannot be reached.`);
        await sleep(wait);
        continue;
      }
      if (response.status === 200) return response;
      const after = Number(response.headers.get("retry-after") ?? Number.NaN);
      const asked = Number.isFinite(after) && after >= 0 ? after * 1000 : null;
      if (BUSY.has(response.status) && wait !== undefined && (asked ?? 0) <= PATIENCE_MS) {
        await response.body?.cancel();
        await sleep(asked ?? wait);
        continue;
      }
      throw refusal(to, response.status, await response.text().catch(() => ""), after);
    }
  }

  return {
    models: () => ledger.models(),
    async generate(call, listener) {
      const { args } = call;
      if (byteLength(JSON.stringify(args)) > AI_LIMITS.call_bytes)
        throw failed("too_large", `A call to a model holds ${AI_LIMITS.call_bytes} bytes at most.`);
      const sent = estimateInput(args);
      const to = await ledger.reserve({
        app: call.app,
        person: call.person,
        model: args.model,
        input: sent,
        output: args.max_output,
      });
      const emit = (event: AiEvent) => listener?.emit(event);
      const limit = listener === undefined ? AI_LIMITS.timeout_ms : AI_LIMITS.stream_timeout_ms;
      const timeout = AbortSignal.timeout(limit);
      const signal =
        listener?.signal === undefined ? timeout : AbortSignal.any([timeout, listener.signal]);

      let answer: Answer | null = null;
      let error: HostError | null = null;
      const reader = new AnswerReader(to.source.api, emit);
      let reached = false;
      try {
        if (to.source.api === "simulated") {
          answer = made(args, sent, emit);
        } else {
          const response = await ask(to, args, signal);
          reached = true;
          await read(response, reader, signal);
          answer = reader.end();
          if (answer.failure !== null) error = hostError("unavailable", clean(answer.failure, to));
          else if (answer.reason === null)
            error = hostError("unavailable", "The model's answer was cut before its end.");
        }
      } catch (thrown) {
        if (Failure.is(thrown)) error = thrown.error;
        else if (timeout.aborted)
          error = hostError("timeout", `The model did not answer in ${limit / 1000} seconds.`);
        else if (signal.aborted) error = hostError("unavailable", "Nobody listens any more.");
        else error = hostError("unavailable", "The model's answer was cut before its end.");
      }
      if (reached) answer ??= reader.end();

      const tokens = answer === null ? NOTHING : counted(answer, sent);
      const cost = to.price === null ? null : costOf(to.price, tokens);
      const { input, output, cached, written } = tokens;
      await ledger.settle(to.id, { input, output, cached, cost: cost ?? 0 });
      const details = {
        model: args.model,
        served_by: to.model,
        source: to.source.id,
        input,
        output,
        cached,
        cost_micros: cost,
        reason: error?.kind ?? answer?.reason ?? null,
      };
      if (error !== null || answer === null || answer.reason === null)
        return {
          answer: {
            ok: false,
            error: error ?? hostError("unavailable", "The model said nothing."),
          },
          details,
        };
      return {
        answer: {
          ok: true,
          result: {
            message: { role: "assistant", content: answer.content },
            reason: answer.reason,
            model: to.model,
            usage: { input, output, cached, written, cost_micros: cost },
            repeated: false,
          },
        },
        details,
      };
    },
  };
}

/** The provider's count; without one, or with one from before the end, what was seen. */
function counted(answer: Answer, sent: number): Tokens {
  const written = Math.ceil(answer.characters / 3);
  if (answer.tokens === null) return { ...NOTHING, input: sent, output: written };
  return answer.reason === null
    ? { ...answer.tokens, output: Math.max(answer.tokens.output, written) }
    : answer.tokens;
}

function made(args: AiGenerateArgs, sent: number, emit: (event: AiEvent) => void): Answer {
  const text = simulated(args);
  for (const piece of text.match(/.{1,24}/gsu) ?? []) emit({ type: "text", text: piece });
  const tokens = { ...NOTHING, input: sent, output: Math.ceil(text.length / 3) };
  const content = [{ type: "text" as const, text }];
  return { content, reason: "stop", failure: null, tokens, characters: text.length };
}

async function read(response: Response, reader: AnswerReader, signal: AbortSignal): Promise<void> {
  const body = response.body?.getReader();
  if (body === undefined) return;
  const stop = () => void body.cancel().catch(() => {});
  signal.addEventListener("abort", stop, { once: true });
  const decoder = new TextDecoder();
  try {
    for (let next = await body.read(); !next.done; next = await body.read()) {
      signal.throwIfAborted();
      reader.push(decoder.decode(next.value, { stream: true }));
    }
    signal.throwIfAborted();
    reader.push(decoder.decode());
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** What an app may read of a provider's words: short, and never the key. */
function clean(message: string, to: AiReservation): string {
  const safe = to.key === null ? message : message.replaceAll(to.key, "[key]");
  return `${to.source.id}: ${[...safe].slice(0, 300).join("")}`;
}

/** What a status that is not an answer means for the app. */
function refusal(to: AiReservation, status: number, body: string, retryAfter: number): Failure {
  const { id } = to.source;
  if (status === 401 || status === 403)
    // Its words may hold a piece of the key.
    return failed("ai_not_configured", `The AI source \`${id}\` refuses the Organization's key.`);
  if (status === 429)
    return failed("rate_limited", `The AI source \`${id}\` takes no more calls for now.`, {
      ...(Number.isFinite(retryAfter) && retryAfter >= 0 ? { retry_after: retryAfter } : {}),
    });
  if (status < 400 || status >= 500)
    return failed("unavailable", `The AI source \`${id}\` failed (${status}).`);
  let said = "";
  try {
    const answer = JSON.parse(body) as { error?: { message?: unknown }; message?: unknown };
    said = String(answer.error?.message ?? answer.message ?? "");
  } catch {
    // Not JSON: the status says enough.
  }
  return failed("malformed_call", clean(said || `refused the call (${status}).`, to));
}
