import type { ServerFrame } from "@stackforge/contracts/realtime";
import { describe, expect, it } from "vitest";

import { RealtimeHub, type RealtimePeer, type RealtimePerson } from "./realtime.ts";

const CHANNELS = {
  issues: { access: "read", presence: false },
  issue: { access: "read", presence: true, send: "write" },
  secret: { access: "admin", presence: false },
  note: { access: "read", presence: false, authorize: "notes.canJoin" },
};

function setup(authorize?: (who: RealtimePerson, key?: string) => boolean) {
  const peers: Array<RealtimePeer & { got: ServerFrame[] }> = [];
  const hub = new RealtimeHub(
    CHANNELS,
    { all: () => peers, save: () => {} },
    authorize ? async (who, _action, where) => authorize(who, where.key) : undefined,
  );
  const connect = (id: string, levels = ["read"], name: string | null = id) => {
    const got: ServerFrame[] = [];
    const peer = {
      id: `c${peers.length}`,
      person: { id, name, levels },
      joined: {},
      got,
      send: (f: ServerFrame) => got.push(f),
    };
    peers.push(peer);
    return peer;
  };
  const say = (peer: RealtimePeer, frame: unknown) => hub.receive(peer, JSON.stringify(frame));
  return { hub, connect, say, peers };
}

describe("RealtimeHub", () => {
  it("hands the app's message to whoever joined the channel", async () => {
    const { hub, connect, say } = setup();
    const ada = connect("ada");
    const bob = connect("bob");
    await say(ada, { t: "join", ch: "issues" });
    expect(ada.got).toEqual([{ t: "joined", ch: "issues" }]);
    expect(hub.publish("issues", undefined, "changed", { key: "OPS-1" })).toBe(1);
    expect(ada.got.at(-1)).toEqual({
      t: "message",
      ch: "issues",
      event: "changed",
      data: { key: "OPS-1" },
      from: null,
    });
    expect(bob.got).toEqual([]);
  });

  it("keeps the instances of a channel apart", async () => {
    const { hub, connect, say } = setup();
    const ada = connect("ada");
    await say(ada, { t: "join", ch: "issue", key: "OPS-1" });
    expect(hub.publish("issue", "OPS-2", "changed", null)).toBe(0);
    expect(hub.publish("issue", "OPS-1", "changed", null)).toBe(1);
  });

  it("refuses a channel the app does not declare, or a level the person lacks", async () => {
    const { connect, say } = setup();
    const ada = connect("ada");
    await say(ada, { t: "join", ch: "nope" });
    await say(ada, { t: "join", ch: "secret" });
    await say(ada, "not json");
    expect(ada.got.map((f) => (f.t === "error" ? f.code : f.t))).toEqual([
      "not_declared",
      "forbidden",
      "malformed",
    ]);
    expect(ada.joined).toEqual({});
  });

  it("shows who is present, once per person, and who leaves", async () => {
    const { hub, connect, say } = setup();
    const ada = connect("ada", ["read"], "Ada");
    const ada2 = connect("ada", ["read"], "Ada");
    const bob = connect("bob", ["read"], "Bob");
    await say(ada, { t: "join", ch: "issue", key: "OPS-1", presence: { typing: false } });
    await say(ada2, { t: "join", ch: "issue", key: "OPS-1", presence: { typing: false } });
    await say(bob, { t: "join", ch: "issue", key: "OPS-1" });
    const joined = bob.got.at(-1);
    expect(joined).toEqual({
      t: "joined",
      ch: "issue",
      key: "OPS-1",
      members: [
        { id: "ada", name: "Ada", state: { typing: false } },
        { id: "bob", name: "Bob", state: {} },
      ],
    });
    await say(bob, { t: "presence", ch: "issue", key: "OPS-1", state: { typing: true } });
    expect(ada.got.at(-1)).toMatchObject({
      t: "presence",
      members: [{ id: "ada" }, { id: "bob", state: { typing: true } }],
    });
    hub.drop(bob);
    expect(ada.got.at(-1)).toMatchObject({ t: "presence", members: [{ id: "ada" }] });
  });

  it("lets a page send only where the channel allows it, signed by the host", async () => {
    const { connect, say } = setup();
    const reader = connect("ada", ["read"], "Ada");
    const writer = connect("bob", ["read", "write"], "Bob");
    await say(reader, { t: "join", ch: "issue", key: "OPS-1" });
    await say(writer, { t: "join", ch: "issue", key: "OPS-1" });
    await say(reader, { t: "send", ch: "issue", key: "OPS-1", event: "typing", data: 1 });
    expect(reader.got.at(-1)).toMatchObject({ t: "error", code: "forbidden" });
    await say(writer, { t: "send", ch: "issue", key: "OPS-1", event: "typing", data: 1 });
    expect(reader.got.at(-1)).toEqual({
      t: "message",
      ch: "issue",
      key: "OPS-1",
      event: "typing",
      data: 1,
      from: { id: "bob", name: "Bob" },
    });
    // No echo to the sender.
    expect(writer.got.filter((f) => f.t === "message")).toEqual([]);
  });

  it("asks the app's authorize action for one instance", async () => {
    const { connect, say } = setup((_who, key) => key === "n1");
    const ada = connect("ada");
    await say(ada, { t: "join", ch: "note", key: "n1" });
    await say(ada, { t: "join", ch: "note", key: "n2" });
    expect(ada.got.map((f) => (f.t === "error" ? f.code : f.t))).toEqual(["joined", "forbidden"]);
    expect(Object.keys(ada.joined)).toEqual(["note:n1"]);
  });

  it("answers a ping", async () => {
    const { connect, say } = setup();
    const ada = connect("ada");
    await say(ada, { t: "ping" });
    expect(ada.got).toEqual([{ t: "pong" }]);
  });
});
