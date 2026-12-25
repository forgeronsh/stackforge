import { HostErrorKind, hostError, operations, type OpName } from "@stackforge/contracts/host-api";
import { Failure, type CheckedCall } from "@stackforge/host-core";

/** Calls the host answers before any work: there is nothing in them to fail. */
type Unfailing = "host.hello" | "telemetry.write" | "audit.record";
const unfailing: readonly string[] = [
  "host.hello",
  "telemetry.write",
  "audit.record",
] satisfies Unfailing[];

type Group<O extends string> = O extends `${infer G}.${string}` ? `${G}.*` : never;
/** A call of host-api/1 (`email.send`), or a whole family of them (`kv.*`). */
export type FailingOp = Exclude<OpName, Unfailing> | Group<Exclude<OpName, Unfailing>>;

export interface FaultOptions {
  /** What the host answers; default `unavailable`. */
  error?: HostErrorKind;
  /** How many calls fail; default: every call until `clear()`. */
  times?: number;
  /** How many calls go through before the first that fails; default 0. */
  after?: number;
  /**
   * Only the calls about this: the name of a queue, a secret, a channel, a job or a bridge, or
   * the host name `http.fetch` calls.
   */
  on?: string;
  /** Seconds the host says to wait (`error.details.retryAfter` in the app). */
  retryAfter?: number;
  /** The message of the error; it starts by `Simulated` when absent. */
  message?: string;
  /**
   * The host does the work, and its answer is lost: the app sees the error and cannot know. What
   * an app must survive when it tries again.
   */
  answerLost?: boolean;
}

/** A failure in force. */
export interface Fault {
  /** How many calls it made fail. */
  readonly hits: number;
  /** Ends it. */
  clear(): void;
}

interface Rule {
  options: FaultOptions;
  matches(call: CheckedCall): boolean;
  seen: number;
  hits: number;
}

/** The calls whose name `op` covers; a name the contract does not know is a mistake of the test. */
function covers(op: string): (name: OpName) => boolean {
  const names = Object.keys(operations).filter((name) => !unfailing.includes(name));
  const covered = op.endsWith(".*")
    ? names.filter((name) => name.startsWith(op.slice(0, -1)))
    : names.filter((name) => name === op);
  if (covered.length === 0)
    throw new TypeError(`No call \`${op}\` can fail. The calls: ${names.join(", ")}.`);
  return (name) => covered.includes(name);
}

/** The failures a test asked for: each one happens after the host's checks, as a real one does. */
export class Faults {
  readonly #rules = new Set<Rule>();

  add(op: FailingOp, options: FaultOptions = {}): Fault {
    if (options.error !== undefined) HostErrorKind.parse(options.error);
    const covered = covers(op);
    const rule: Rule = {
      options,
      matches: (call) =>
        covered(call.op) && (options.on === undefined || options.on === call.target),
      seen: 0,
      hits: 0,
    };
    this.#rules.add(rule);
    return {
      get hits() {
        return rule.hits;
      },
      clear: () => void this.#rules.delete(rule),
    };
  }

  clear(): void {
    this.#rules.clear();
  }

  /** The host's `around`: the first failure in force that covers the call decides. */
  async around(call: CheckedCall, run: () => unknown): Promise<unknown> {
    for (const rule of this.#rules) {
      if (!rule.matches(call)) continue;
      const { after = 0, times = Infinity } = rule.options;
      rule.seen += 1;
      if (rule.seen <= after || rule.hits >= times) continue;
      rule.hits += 1;
      if (rule.options.answerLost === true) await run();
      throw new Failure(this.#error(call, rule.options));
    }
    return run();
  }

  #error(call: CheckedCall, options: FaultOptions) {
    const kind = options.error ?? "unavailable";
    const about = call.target === null ? "" : ` on \`${call.target}\``;
    return hostError(
      kind,
      options.message ?? `Simulated: \`${call.op}\`${about} fails (${kind}).`,
      options.retryAfter === undefined ? {} : { retry_after: options.retryAfter },
    );
  }
}
