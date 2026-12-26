import type {
  AiEvent,
  AiGenerateResult,
  AiMessage,
  HostReply,
} from "@stackforge/contracts/host-api";
import { z } from "zod";

import type {
  Ai,
  AiAsk,
  AiCallOptions,
  AiContent,
  AiReply,
  AiStream,
  AiUsage,
  Files,
} from "../context.ts";
import { StackforgeError, isStackforgeError } from "../errors.ts";
import { toBase64 } from "./base64.ts";
import { decode } from "./codec.ts";
import { fromHostError, type HostSession } from "./host.ts";
import { jsonSchemaOf, portable } from "./schema.ts";

type UserPart = Extract<AiMessage, { role: "user" }>["content"][number];

const text = (value: string) => ({ type: "text" as const, text: value });

/** What the model is asked, with the bytes of the files it is given. */
async function contentOf(given: string | readonly AiContent[], files: () => Files) {
  if (typeof given === "string") return [text(given)];
  const parts: UserPart[] = [];
  for (const part of given) {
    if (typeof part === "string") {
      parts.push(text(part));
      continue;
    }
    if ("data" in part) {
      parts.push({
        type: "file",
        media_type: part.contentType,
        data: toBase64(part.data),
        ...(part.name === undefined ? {} : { name: part.name }),
      });
      continue;
    }
    const [info, data] = await Promise.all([files().head(part.file), files().get(part.file)]);
    if (info === null || data === null)
      throw new StackforgeError("NOT_FOUND", `There is no file \`${part.file}\`.`);
    const type = part.contentType ?? info.contentType;
    if (type === null)
      throw new StackforgeError(
        "INVALID_INPUT",
        `The file \`${part.file}\` has no content type: give one to the model.`,
      );
    parts.push({
      type: "file",
      // `text/plain; charset=utf-8`: the type alone.
      media_type: type.split(";")[0]!.trim().toLowerCase(),
      data: toBase64(data),
      name: part.file.slice(part.file.lastIndexOf("/") + 1),
    });
  }
  return parts;
}

async function messagesOf(ask: AiAsk, files: () => Files): Promise<AiMessage[]> {
  const messages: AiMessage[] = ask.system === undefined ? [] : [system(ask.system)];
  for (const message of ask.messages ?? [])
    messages.push(
      typeof message.content === "string"
        ? ({ role: message.role, content: [text(message.content)] } as AiMessage)
        : (message as AiMessage),
    );
  if (ask.prompt !== undefined)
    messages.push({ role: "user", content: await contentOf(ask.prompt, files) });
  return messages;
}
const system = (said: string): AiMessage => ({ role: "system", content: [text(said)] });

const optionsOf = (ask: AiCallOptions) => ({
  model: ask.model,
  ...(ask.maxOutput === undefined ? {} : { max_output: ask.maxOutput }),
  ...(ask.effort === undefined ? {} : { effort: ask.effort }),
  ...(ask.key === undefined ? {} : { key: ask.key }),
});

const usageOf = (usage: AiGenerateResult["usage"]): AiUsage => ({
  input: usage.input,
  output: usage.output,
  cached: usage.cached,
  written: usage.written,
  costMicros: usage.cost_micros,
});

const sumOf = (a: AiUsage, b: AiUsage): AiUsage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cached: a.cached + b.cached,
  written: a.written + b.written,
  costMicros: a.costMicros === null || b.costMicros === null ? null : a.costMicros + b.costMicros,
});

const said = (result: AiGenerateResult) =>
  result.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");

function replyOf(model: string, result: AiGenerateResult): AiReply {
  if (result.reason === "refused")
    throw new StackforgeError("PRECONDITION_FAILED", `The model \`${model}\` declined to answer.`, {
      data: { model, reason: "refused" },
    });
  return {
    text: said(result),
    cut: result.reason === "length",
    message: result.message,
    model: result.model,
    usage: usageOf(result.usage),
  };
}

/** The JSON of an answer; a model that no provider holds to a schema may fence it. */
function jsonOf(answer: string): unknown {
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(answer);
  return JSON.parse(fenced?.[1] ?? answer);
}

/** The lines of a stream, as JSON. */
async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let held = "";
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      held += decoder.decode(next.value, { stream: true });
      const lines = held.split("\n");
      held = lines.pop()!;
      for (const line of lines) if (line !== "") yield JSON.parse(line);
    }
    if (held !== "") yield JSON.parse(held);
  } finally {
    // Stopped halfway: the host stops the call.
    await reader.cancel().catch(() => undefined);
  }
}

type Line = AiEvent | { type: "reply"; reply: HostReply };

/** `ctx.ai`, on host-api/1. */
export function aiOf(session: HostSession, files: () => Files): Ai {
  const generate = (args: unknown) => session.call<AiGenerateResult>("ai.generate", null, args);

  return {
    models: async () =>
      (await session.call<{ models: Awaited<ReturnType<Ai["models"]>> }>("ai.models", null, {}))
        .models,

    generate,

    text: async (ask) =>
      replyOf(
        ask.model,
        await generate({ ...optionsOf(ask), messages: await messagesOf(ask, files) }),
      ),

    object: async (ask) => {
      const wanted = jsonSchemaOf(ask.output, "input");
      // Every provider wants an object at the top.
      const whole = wanted["type"] === "object" && wanted["anyOf"] === undefined;
      const { $defs, ...inner } = wanted;
      const output = portable(
        whole
          ? wanted
          : {
              type: "object",
              properties: { value: inner },
              required: ["value"],
              ...($defs === undefined ? {} : { $defs }),
            },
      );
      const read = (answer: string) => {
        const json = jsonOf(answer);
        const value = whole ? json : (json as { value?: unknown } | null)?.value;
        return ask.output.safeParse(decode(value, ask.output));
      };
      const messages = await messagesOf(ask, files);
      let spent: AiUsage | undefined;
      for (let first = true; ; first = false) {
        const reply = replyOf(
          ask.model,
          await generate({
            ...optionsOf(ask),
            // Another question, so another key; the same one when the whole call is made again.
            ...(ask.key === undefined || first ? {} : { key: `${ask.key}:again`.slice(-256) }),
            messages,
            output,
          }),
        );
        spent = spent === undefined ? reply.usage : sumOf(spent, reply.usage);
        if (reply.cut)
          throw new StackforgeError(
            "TOO_LARGE",
            `The answer of \`${ask.model}\` was cut before its end: raise \`maxOutput\`.`,
          );
        let wrong: string;
        try {
          const found = read(reply.text);
          if (found.success)
            return { value: found.data, message: reply.message, model: reply.model, usage: spent };
          wrong = z.prettifyError(found.error);
        } catch {
          wrong = "It is not JSON.";
        }
        if (!first)
          throw new StackforgeError(
            "UNAVAILABLE",
            `\`${ask.model}\` did not answer in the shape asked for, twice.`,
            { data: { model: ask.model, wrong } },
          );
        if (reply.message.content.length > 0) messages.push(reply.message);
        messages.push({
          role: "user",
          content: [
            text(
              `Your answer does not follow the schema:\n${wrong}\nAnswer again, whole and right.`,
            ),
          ],
        });
      }
    },

    stream: (ask) => streamOf(session, ask, files),
  };
}

function streamOf(session: HostSession, ask: AiAsk, files: () => Files): AiStream {
  let settle!: { resolve(reply: AiReply): void; reject(error: unknown): void };
  const reply = new Promise<AiReply>((resolve, reject) => void (settle = { resolve, reject }));
  // Whoever only reads the pieces gets the error there.
  reply.catch(() => undefined);

  async function* events(): AsyncGenerator<AiEvent> {
    try {
      const args = { ...optionsOf(ask), messages: await messagesOf(ask, files) };
      const stream = await session.stream("ai.generate", null, args);
      for await (const line of linesOf(stream) as AsyncGenerator<Line>) {
        if (line.type !== "reply") {
          yield line;
          continue;
        }
        if (!line.reply.ok) throw fromHostError("ai.generate", line.reply.error);
        settle.resolve(replyOf(ask.model, line.reply.result as AiGenerateResult));
        return;
      }
      throw new StackforgeError("UNAVAILABLE", "The model's answer was cut before its end.");
    } catch (error) {
      const told = isStackforgeError(error)
        ? error
        : new StackforgeError(
            "UNAVAILABLE",
            "The model's answer was cut before its end.",
            {},
            error,
          );
      settle.reject(told);
      throw told;
    } finally {
      settle.reject(new StackforgeError("UNAVAILABLE", "The answer was not read to its end."));
    }
  }
  const source = events();
  let taken = false;
  const take = () => {
    if (taken) throw new StackforgeError("INTERNAL", "An answer is read once, as it comes.");
    taken = true;
    return source;
  };
  return {
    events: take,
    async *[Symbol.asyncIterator]() {
      for await (const event of take()) if (event.type === "text") yield event.text;
    },
    reply: async () => {
      if (!taken) for await (const _ of take());
      return reply;
    },
  };
}
