import { DatabaseSync } from "node:sqlite";

import { RealtimeHub } from "@stackforge/host-core";
import { expect, it } from "vitest";

import { attach, JOINED_TABLE, socketPeers, type SocketPerson } from "./realtime.ts";

/** A host's storage that says what it was asked, and its sockets. */
function host() {
  const db = new DatabaseSync(":memory:");
  db.exec(JOINED_TABLE);
  const reads: string[] = [];
  const sql = {
    exec(query: string, ...bindings: (string | null)[]) {
      if (query.startsWith("SELECT")) reads.push(query);
      const rows = db.prepare(query).all(...bindings);
      return { raw: () => rows.map((row) => Object.values(row)) };
    },
  } as unknown as SqlStorage;
  const sockets: WebSocket[] = [];
  const socket = (id: string) => {
    const got: any[] = [];
    let kept: unknown;
    const ws = {
      serializeAttachment: (value: unknown) => void (kept = structuredClone(value)),
      deserializeAttachment: () => kept,
      send: (text: string) => void got.push(JSON.parse(text)),
    } as unknown as WebSocket;
    attach(ws, { id, name: id, levels: ["read"] } as unknown as SocketPerson);
    sockets.push(ws);
    return { ws, got };
  };
  const wake = () => {
    const peers = socketPeers(() => sockets, sql);
    const rule = { access: "read", send: "read", presence: false, authorize: "may" };
    // The app takes a moment to say who may join.
    const hub = new RealtimeHub({ page: rule }, peers, async () => {
      await new Promise((done) => setTimeout(done, 5));
      return true;
    });
    const say = (ws: WebSocket, frame: object) => hub.receive(peers.of(ws)!, JSON.stringify(frame));
    return { hub, peers, say };
  };
  return { reads, socket, sockets, wake };
}

it("reads the channels of the sockets once, however many messages pass", async () => {
  const h = host();
  const [ada, bob] = [h.socket("ada"), h.socket("bob")];
  const first = h.wake();
  for (const { ws } of [ada, bob]) await first.say(ws, { t: "join", ch: "page", key: "p1" });
  for (let i = 0; i < 20; i += 1)
    await first.say(ada.ws, { t: "send", ch: "page", key: "p1", event: "typed", data: i });
  expect(bob.got.filter((frame) => frame.t === "message")).toHaveLength(20);
  expect(h.reads).toHaveLength(1);

  // The host slept: the sockets are still in their channels.
  const again = h.wake();
  expect(again.hub.publish("page", "p1", "saved", null)).toBe(2);
  again.peers.forget(ada.ws);
  expect(again.hub.publish("page", "p1", "saved", null)).toBe(1);
  expect(h.wake().hub.publish("page", "p1", "saved", null)).toBe(1);
});

it("a page that joins two channels at once is in both", async () => {
  const h = host();
  const { ws } = h.socket("ada");
  const { say } = h.wake();
  await Promise.all(["p1", "p2"].map((key) => say(ws, { t: "join", ch: "page", key })));
  // As it is kept, once the host slept.
  const { hub } = h.wake();
  expect(["p1", "p2"].map((key) => hub.publish("page", key, "saved", null))).toEqual([1, 1]);
});
