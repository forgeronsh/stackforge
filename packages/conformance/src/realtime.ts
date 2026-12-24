import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { RealtimeChannelRule } from "@stackforge/contracts/realtime";
import { z } from "zod";

import { mismatches, substitute } from "./match.ts";

/*
 * The conformance suite of realtime/1: what the pages of an app say on their sockets, and every
 * frame each of them gets back. The hub of host-core, the App Host of Forgeron Cloud over real
 * WebSockets and the Rust front (`crates/sf-front/tests/realtime.rs`) replay the same file.
 */

/** Every frame each peer gets from one step; a peer not named gets none. */
const Expected = z.record(z.string(), z.array(z.record(z.string(), z.unknown())));

const RealtimeStep = z.union([
  z.strictObject({ from: z.string(), frame: z.unknown(), expect: Expected }),
  /** A text that may not be JSON. */
  z.strictObject({ from: z.string(), text: z.string(), expect: Expected }),
  /** The app's own message, and how many connections it reached. */
  z.strictObject({
    publish: z.strictObject({
      ch: z.string(),
      key: z.string().optional(),
      event: z.string(),
      data: z.json(),
    }),
    delivered: z.int(),
    expect: Expected,
  }),
  z.strictObject({ close: z.string(), expect: Expected }),
]);

const RealtimeGuarantee = z.strictObject({
  id: z.string().regex(/^RT-\d{2}$/),
  title: z.string(),
  /** The open connections, in order: a person's id, `bob#2` being a second tab of `bob`. */
  peers: z.record(
    z.string(),
    z.strictObject({ name: z.string().nullable(), levels: z.array(z.string()) }),
  ),
  steps: z.array(RealtimeStep).min(1),
});
export type RealtimeGuarantee = z.infer<typeof RealtimeGuarantee>;

const RealtimeSuite = z.strictObject({
  suite: z.literal("realtime/1"),
  title: z.string(),
  channels: z.record(z.string(), z.custom<RealtimeChannelRule>()),
  /** What the app's `authorize` action answers for each instance; `fails`: it breaks. */
  authorize: z.record(z.string(), z.union([z.boolean(), z.literal("fails")])),
  guarantees: z.array(RealtimeGuarantee).min(1),
});
export type RealtimeSuite = z.infer<typeof RealtimeSuite>;

export function loadRealtimeSuite(): RealtimeSuite {
  const file = new URL("../guarantees/realtime/pages.json", import.meta.url).href;
  return RealtimeSuite.parse(JSON.parse(readFileSync(fileURLToPath(file), "utf8")));
}

export interface RealtimePersonUnderTest {
  id: string;
  name: string | null;
  levels: string[];
}

/** A host's realtime under test, fresh for each guarantee. */
export interface RealtimeUnderTest {
  connect(peer: string, person: RealtimePersonUnderTest): void | Promise<void>;
  say(peer: string, text: string): void | Promise<void>;
  publish(
    ch: string,
    key: string | undefined,
    event: string,
    data: unknown,
  ): number | Promise<number>;
  close(peer: string): void | Promise<void>;
  /**
   * The frames `peer` got since the last time, once `count` are there. A host behind a network
   * waits for them, then a little more: a frame too many must be seen.
   */
  take(peer: string, count: number): unknown[] | Promise<unknown[]>;
}

/** Runs one guarantee; gives what differs, nothing when it holds. */
export async function runRealtimeGuarantee(
  host: RealtimeUnderTest,
  guarantee: RealtimeGuarantee,
): Promise<string[]> {
  const failures: string[] = [];
  const open = new Set(Object.keys(guarantee.peers));
  for (const [peer, { name, levels }] of Object.entries(guarantee.peers))
    await host.connect(peer, { id: peer.split("#")[0] ?? peer, name, levels });
  for (const [index, step] of guarantee.steps.entries()) {
    const where = `step ${index + 1}`;
    if ("publish" in step) {
      const { ch, key, event, data } = step.publish;
      const delivered = await host.publish(ch, key, event, data);
      if (delivered !== step.delivered)
        failures.push(`${where}: delivered ${delivered}, expected ${step.delivered}`);
    } else if ("close" in step) {
      open.delete(step.close);
      await host.close(step.close);
    } else {
      const text = "text" in step ? step.text : JSON.stringify(substitute(step.frame, {}));
      await host.say(step.from, text);
    }
    for (const peer of open) {
      const expected = step.expect[peer] ?? [];
      const got = await host.take(peer, expected.length);
      for (const problem of mismatches(expected, got))
        failures.push(`${where}: ${peer} ${problem}`);
      // `mismatches` reads a subset: a field too many in a frame is seen here.
      for (const [i, frame] of got.entries()) {
        const extra = Object.keys(frame as object).filter(
          (k) => k !== "message" && !(k in (expected[i] ?? {})),
        );
        if (extra.length > 0) failures.push(`${where}: ${peer} /${i}: also ${extra.join(", ")}`);
      }
    }
  }
  return failures;
}
