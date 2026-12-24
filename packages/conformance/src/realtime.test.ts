import type { ServerFrame } from "@stackforge/contracts/realtime";
import { RealtimeHub, type RealtimePeer } from "@stackforge/host-core";
import { describe, expect, it } from "vitest";

import { loadRealtimeSuite, runRealtimeGuarantee, type RealtimeUnderTest } from "./index.ts";

const suite = loadRealtimeSuite();

/** The hub of host-core over plain objects, as the App Host runs it over its sockets. */
function hub(): RealtimeUnderTest {
  const peers = new Map<string, RealtimePeer & { got: ServerFrame[] }>();
  const realtime = new RealtimeHub(
    suite.channels,
    { all: () => peers.values(), save: () => {} },
    (_person, _action, { key }) => {
      const answer = suite.authorize[key ?? ""] ?? false;
      return answer === "fails" ? Promise.reject(new Error("broke")) : Promise.resolve(answer);
    },
  );
  const of = (peer: string) => peers.get(peer)!;
  return {
    connect(peer, person) {
      const got: ServerFrame[] = [];
      peers.set(peer, { id: peer, person, joined: {}, got, send: (f) => void got.push(f) });
    },
    say: (peer, text) => realtime.receive(of(peer), text),
    publish: (ch, key, event, data) => realtime.publish(ch, key, event, data as never),
    close(peer) {
      const gone = of(peer);
      peers.delete(peer);
      realtime.drop(gone);
    },
    take: (peer) => of(peer).got.splice(0),
  };
}

describe("realtime/1 conformance against the hub of host-core", () => {
  it.each(suite.guarantees)("$id $title", async (guarantee) => {
    expect(await runRealtimeGuarantee(hub(), guarantee)).toEqual([]);
  });

  it("numbers its guarantees in order", () => {
    expect(suite.guarantees.map((g) => Number(g.id.slice(3)))).toEqual(
      suite.guarantees.map((_, i) => i + 1),
    );
  });
});
