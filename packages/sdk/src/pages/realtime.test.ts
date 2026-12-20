import { afterEach, describe, expect, it, vi } from "vitest";

import { RealtimeConnection, type RealtimeFrame } from "./realtime.ts";

class FakeSocket extends EventTarget {
  readyState = 0;
  sent: unknown[] = [];
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  receive(frame: unknown) {
    this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(frame) }));
  }
}

afterEach(() => vi.useRealTimers());

describe("RealtimeConnection", () => {
  it("joins on open, routes frames by topic, and leaves with the last listener", () => {
    const sockets: FakeSocket[] = [];
    const conn = new RealtimeConnection(
      () => "ws://app/_sf/realtime",
      () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s as unknown as WebSocket;
      },
    );
    const got: RealtimeFrame[] = [];
    const stop = conn.subscribe({ channel: "issue", key: "OPS-1" }, (f) => got.push(f), {
      typing: false,
    });
    const socket = sockets[0]!;
    socket.open();
    expect(socket.sent).toEqual([
      { t: "join", ch: "issue", key: "OPS-1", presence: { typing: false } },
    ]);
    socket.receive({ t: "message", ch: "issue", key: "OPS-2", event: "x", data: null, from: null });
    socket.receive({ t: "message", ch: "issue", key: "OPS-1", event: "x", data: 1, from: null });
    expect(got).toHaveLength(1);
    // A second listener starts from who was present.
    socket.receive({ t: "presence", ch: "issue", key: "OPS-1", members: [] });
    const late: RealtimeFrame[] = [];
    const stopLate = conn.subscribe({ channel: "issue", key: "OPS-1" }, (f) => late.push(f));
    expect(late).toEqual([{ t: "presence", ch: "issue", key: "OPS-1", members: [] }]);
    conn.setPresence({ channel: "issue", key: "OPS-1" }, { typing: true });
    stopLate();
    stop();
    expect(socket.sent.slice(1)).toEqual([
      { t: "presence", ch: "issue", key: "OPS-1", state: { typing: true } },
      { t: "leave", ch: "issue", key: "OPS-1" },
    ]);
    expect(socket.readyState).toBe(3);
  });

  it("reconnects after a lost connection and joins again", () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const conn = new RealtimeConnection(
      () => "ws://app/_sf/realtime",
      () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s as unknown as WebSocket;
      },
    );
    conn.subscribe({ channel: "issues" }, () => {});
    sockets[0]!.open();
    sockets[0]!.close();
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(sockets[1]!.sent).toEqual([{ t: "join", ch: "issues" }]);
    conn.close();
  });
});
