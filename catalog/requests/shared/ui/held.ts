// Answers held for a few seconds, the time to undo them. The request leaves the list at once; the
// answer goes when its toast closes, or straight away when the person leaves the page. A refusal
// puts the request back and says why.
import { action } from "@stackforge/sdk/pages";

import { sayError } from "./notices.ts";

export interface Answer {
  /** The request. */
  id: string;
  action: string;
  input: unknown;
}

interface Held {
  answers: readonly Answer[];
  /** Runs an action of the page, which reads its lists again after. */
  run: (answer: Answer) => Promise<unknown>;
  state: "held" | "sending" | "sent";
}

let held: Held[] = [];
let hidden: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function set(next: Held[]): void {
  held = next;
  hidden = new Set(next.flatMap((h) => h.answers.map((a) => a.id)));
  for (const listener of listeners) listener();
}

export const heldStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  /** The requests answered here that the server has not told yet. */
  hidden: (): ReadonlySet<string> => hidden,
};

const drop = (one: Held): void => set(held.filter((h) => h !== one));

async function send(one: Held): Promise<void> {
  one.state = "sending";
  const results = await Promise.allSettled(one.answers.map((a) => one.run(a)));
  const refused = results.find((r) => r.status === "rejected");
  if (refused) {
    drop(one);
    sayError(refused.reason);
  } else one.state = "sent";
}

/** Holds answers; gives what sends them and what takes them back. */
export function hold(answers: readonly Answer[], run: Held["run"]) {
  const one: Held = { answers, run, state: "held" };
  set([...held, one]);
  return {
    send: () => (one.state === "held" && held.includes(one) ? void send(one) : undefined),
    undo: () => (one.state === "held" ? drop(one) : undefined),
  };
}

/** Sends all that is held. `leaving`: the page goes away, the calls must outlive it. */
export function flush(leaving = false): void {
  for (const one of held.filter((h) => h.state === "held")) {
    if (leaving) one.run = (a) => action(a.action, a.input, { keepalive: true });
    void send(one);
  }
}

/** The lists were read again: what was sent shows as the server says. */
export function settled(): void {
  if (held.some((h) => h.state === "sent")) set(held.filter((h) => h.state === "held"));
}
