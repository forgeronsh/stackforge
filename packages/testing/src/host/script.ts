import {
  hostError,
  type AiEvent,
  type AiGenerateArgs,
  type AiPart,
  type HostError,
} from "@stackforge/contracts/host-api";
import { Failure, type AiOutcome, type AiService } from "@stackforge/host-core";

/** What a model does in a test, one step per call the app makes. */
export type Scripted =
  | { text: string }
  /** The answer of `ai.object`, before the app's schema checks it. */
  | { object: unknown }
  /** It asks for a tool. */
  | { call: string; input: unknown }
  | { calls: readonly { call: string; input: unknown }[]; text?: string }
  /**
   * What goes wrong: a budget is spent, the Organization does not offer the model or has set
   * nothing up, the provider is down, the answer stops halfway (`cut`) or at its most tokens
   * (`length`), the model declines.
   */
  | {
      fails: "budget" | "model" | "setup" | "down" | "cut" | "length" | "declined";
      /** What it said before, for `cut` and `length`. */
      text?: string;
    };

/** The models of a test, and what the app asked them. */
export interface AiScript {
  readonly calls: readonly AiGenerateArgs[];
  /** @internal */
  readonly service: AiService;
}

const said = (text: string): AiPart[] => (text === "" ? [] : [{ type: "text", text }]);

const REFUSED: Partial<Record<string, () => HostError>> = {
  // In a test a month has one length.
  budget: () =>
    hostError("budget_exhausted", "The month's AI budget of this app cannot pay for this call.", {
      retry_after: 86_400,
    }),
  model: () => hostError("model_refused", "The Organization has no such model."),
  setup: () => hostError("ai_not_configured", "The Organization has not set up AI yet."),
};

/**
 * The models of a test: each call gets the next step, or what a step made from the call gives.
 * Nothing is paid and nothing leaves. `testApp({ app, ai: script([{ text: "Hello" }]) })`.
 */
export function script(
  steps: readonly (Scripted | ((call: AiGenerateArgs) => Scripted))[],
): AiScript {
  const calls: AiGenerateArgs[] = [];
  let toolCalls = 0;
  const service: AiService = {
    models: () =>
      ["fast", "smart"].map((name) => ({
        name,
        model: "scripted",
        source: "script",
        europe: true,
      })),
    async generate({ args }, listener) {
      const step = steps[calls.length];
      calls.push(args);
      if (step === undefined)
        throw new Error(
          `The app asked a model ${calls.length} times: its script has ${steps.length} answers.`,
        );
      const does = typeof step === "function" ? step(args) : step;
      const failure = "fails" in does ? does.fails : undefined;
      const refused = failure === undefined ? undefined : REFUSED[failure];
      if (refused !== undefined) throw new Failure(refused());

      const text =
        "object" in does ? JSON.stringify(does.object) : "text" in does ? (does.text ?? "") : "";
      const asked = "call" in does ? [does] : "calls" in does ? does.calls : [];
      const content: AiPart[] = [
        ...said(text),
        ...asked.map(({ call, input }) => ({
          type: "tool_call" as const,
          id: `call_${(toolCalls += 1)}`,
          name: call,
          // As the wire carries it.
          input: JSON.parse(JSON.stringify(input ?? {})),
        })),
      ];
      for (const part of content) {
        if (part.type !== "text") listener?.emit(part as AiEvent);
        else
          for (const word of part.text.split(/(?<=\s)/))
            listener?.emit({ type: "text", text: word });
      }
      const usage = {
        input: Math.ceil(JSON.stringify(args.messages).length / 3),
        output: Math.ceil(JSON.stringify(content).length / 3),
      };
      const details = { model: args.model, served_by: "scripted", source: "script", ...usage };
      const answer: AiOutcome["answer"] =
        failure === "down" || failure === "cut"
          ? {
              ok: false,
              error: hostError(
                "unavailable",
                failure === "down"
                  ? "The AI source `script` cannot be reached."
                  : "The model's answer was cut before its end.",
              ),
            }
          : {
              ok: true,
              result: {
                message: { role: "assistant", content },
                reason:
                  failure === "declined"
                    ? "refused"
                    : failure === "length"
                      ? "length"
                      : asked.length > 0
                        ? "tool_calls"
                        : "stop",
                model: "scripted",
                usage: { ...usage, cached: 0, written: 0, cost_micros: 0 },
                repeated: false,
              },
            };
      return {
        answer,
        details: { ...details, cached: 0, cost_micros: 0, reason: failure ?? "stop" },
      };
    },
  };
  return { calls, service };
}
