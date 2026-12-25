import { resolveBridge, type Manifest, type ProvidedBridges } from "@stackforge/contracts/manifest";

import type { BridgeEvent } from "./host.ts";
import type { Start } from "./work.ts";

/** The manifest's `bridges` of an app that is told of events. */
export type ConsumerBridges = Pick<Manifest["bridges"], "consumes" | "handlers">;

/**
 * The runs an event of another app starts in this one: none when the contract is no longer the one
 * this app was built with. Their key makes an event told twice the same runs.
 */
export function bridgeRuns(
  { consumes, handlers = {} }: ConsumerBridges,
  { from, name, id, at, data, hops }: BridgeEvent,
  provides: ProvidedBridges,
): Start[] {
  return Object.entries(handlers).flatMap(([handler, { on }]) => {
    const consumed = consumes[on];
    if (consumed?.event !== true || consumed.app !== from || consumed.operation !== name) return [];
    if (!resolveBridge(consumed, provides).ok) return [];
    return [
      {
        id: crypto.randomUUID(),
        kind: "bridge" as const,
        name: handler,
        key: `${from}:${id}`,
        input: { id, at, data },
        // The work of the app itself: nobody of the other one is behind it.
        person: {
          kind: "job" as const,
          id: handler,
          levels: [],
          name: null,
          teams: [],
          hops: hops + 1,
        },
      },
    ];
  });
}
