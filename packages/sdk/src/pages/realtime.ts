/// <reference lib="dom" />
/*
 * The realtime of a page (realtime/1, M03): one WebSocket per page at `/_sf/realtime`, shared by
 * every channel the page joins. It reconnects by itself after a growing delay and joins its
 * channels again; listeners then get a `joined` frame, so that what they show can be read again
 * (a message sent while the page was away does not come back). The host checks every join: a
 * page asks, it never decides.
 */

import {
  REALTIME_PATH,
  topicOf,
  type Json,
  type PresenceMember,
  type ServerFrame,
} from "@stackforge/contracts/realtime";

import { withBase } from "./base.ts";

export type { PresenceMember } from "@stackforge/contracts/realtime";

/** Where a page listens: a channel, or one instance of it (`key`, an issue's id). */
export interface Where {
  channel: string;
  key?: string;
}

/** What a page receives on a channel it joined. */
export type RealtimeFrame = Extract<ServerFrame, { ch?: string }>;
type Listener = (frame: RealtimeFrame) => void;

interface Subscription {
  ch: string;
  key?: string;
  /** The person's state on a presence channel, as the page last set it. */
  presence?: Json;
  listeners: Set<Listener>;
  /** Who was present at the last news: a listener that comes later starts from it. */
  members?: RealtimeFrame;
}

/** The longest wait between two attempts to reconnect, in milliseconds. */
const MAX_DELAY_MS = 30_000;
/** A ping keeps proxies from closing a quiet socket. */
const PING_MS = 25_000;

export class RealtimeConnection {
  readonly #url: () => string;
  readonly #open: (url: string) => WebSocket;
  readonly #subs = new Map<string, Subscription>();
  #socket: WebSocket | null = null;
  #attempt = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #ping: ReturnType<typeof setInterval> | null = null;

  constructor(url: () => string, open: (url: string) => WebSocket = (u) => new WebSocket(u)) {
    this.#url = url;
    this.#open = open;
  }

  /** Joins a channel for `listener`; the returned function leaves it. */
  subscribe(where: Where, listener: Listener, presence?: Json): () => void {
    const topic = topicOf(where.channel, where.key);
    let sub = this.#subs.get(topic);
    if (sub === undefined) {
      sub = {
        ch: where.channel,
        ...(where.key === undefined ? {} : { key: where.key }),
        ...(presence === undefined ? {} : { presence }),
        listeners: new Set(),
      };
      this.#subs.set(topic, sub);
      this.#join(sub);
    }
    sub.listeners.add(listener);
    if (sub.members !== undefined) listener(sub.members);
    this.#connect();
    return () => {
      const current = this.#subs.get(topic);
      if (current === undefined) return;
      current.listeners.delete(listener);
      if (current.listeners.size > 0) return;
      this.#subs.delete(topic);
      this.#frame({ t: "leave", ch: current.ch, ...this.#keyOf(current) });
      if (this.#subs.size === 0) this.close();
    };
  }

  /** Replaces the person's state on a presence channel the page joined. */
  setPresence(where: Where, state: Json): void {
    const sub = this.#subs.get(topicOf(where.channel, where.key));
    if (sub === undefined) return;
    sub.presence = state;
    this.#frame({ t: "presence", ch: sub.ch, ...this.#keyOf(sub), state });
  }

  /** Sends a message to the others in the channel, where the app's `send` allows it. */
  send(where: Where, event: string, data: Json = null): void {
    this.#frame({
      t: "send",
      ch: where.channel,
      ...(where.key === undefined ? {} : { key: where.key }),
      event,
      data,
    });
  }

  close(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    if (this.#ping !== null) clearInterval(this.#ping);
    this.#timer = null;
    this.#ping = null;
    const socket = this.#socket;
    this.#socket = null;
    socket?.close(1000);
  }

  #keyOf(sub: { key?: string }) {
    return sub.key === undefined ? {} : { key: sub.key };
  }

  #join(sub: Subscription): void {
    this.#frame({
      t: "join",
      ch: sub.ch,
      ...this.#keyOf(sub),
      ...(sub.presence === undefined ? {} : { presence: sub.presence }),
    });
  }

  #frame(frame: Record<string, unknown>): void {
    if (this.#socket?.readyState === 1) this.#socket.send(JSON.stringify(frame));
  }

  #connect(): void {
    if (this.#socket !== null || this.#timer !== null || this.#subs.size === 0) return;
    let socket: WebSocket;
    try {
      socket = this.#open(this.#url());
    } catch {
      this.#retry();
      return;
    }
    this.#socket = socket;
    socket.addEventListener("open", () => {
      this.#attempt = 0;
      for (const sub of this.#subs.values()) this.#join(sub);
      this.#ping = setInterval(() => this.#frame({ t: "ping" }), PING_MS);
    });
    socket.addEventListener("message", (event) => {
      let frame: ServerFrame;
      try {
        frame = JSON.parse(String(event.data)) as ServerFrame;
      } catch {
        return;
      }
      if (frame.t === "pong" || frame.ch === undefined) return;
      const sub = this.#subs.get(topicOf(frame.ch, frame.key));
      if (sub !== undefined && membersOf(frame) !== undefined) sub.members = frame;
      for (const listener of sub?.listeners ?? []) listener(frame);
    });
    socket.addEventListener("close", () => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      if (this.#ping !== null) clearInterval(this.#ping);
      this.#ping = null;
      this.#retry();
    });
  }

  #retry(): void {
    if (this.#subs.size === 0) return;
    // 0.5 s, 1 s, 2 s... up to 30 s, with some jitter so that a host's restart is not a crowd.
    const delay = Math.min(MAX_DELAY_MS, 500 * 2 ** this.#attempt) * (0.75 + Math.random() / 2);
    this.#attempt += 1;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#connect();
    }, delay);
  }
}

let shared: RealtimeConnection | null = null;

/** The page's one connection, opened on the first channel it joins. */
export function realtime(): RealtimeConnection {
  shared ??= new RealtimeConnection(() => {
    const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${scheme}//${window.location.host}${withBase(REALTIME_PATH)}`;
  });
  return shared;
}

/** Who is present, as a presence channel last said. */
export function membersOf(frame: RealtimeFrame): PresenceMember[] | undefined {
  return frame.t === "presence" || frame.t === "joined" ? frame.members : undefined;
}
