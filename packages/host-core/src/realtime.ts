/**
 * The realtime of an app (M03, realtime/1) without its transport: who joined which channel,
 * who is present, and who gets a message. The App Host of Forgeron Cloud runs it over its
 * WebSockets (which sleep between messages, so the joined channels live on each socket), the
 * tests over plain objects; the Local Runtime's front answers the same in Rust.
 */
import {
  ClientFrame,
  realtimeLimits,
  topicOf,
  type Json,
  type PresenceMember,
  type RealtimeChannelRule,
  type RealtimeRefusal,
  type ServerFrame,
} from "@stackforge/contracts/realtime";

import { byteLength } from "./bytes.ts";

/** Who a connection belongs to, as the front door resolved their session. */
export interface RealtimePerson {
  id: string;
  name: string | null;
  /** Their access levels in this app (`read`, `write`, the app's own). */
  levels: string[];
}

/** One channel, or one instance of it, a connection is in. */
export interface Joined {
  ch: string;
  key?: string;
  /** Their presence state; `null` on a channel without presence. */
  state: Json;
}

/** One connection of a page. */
export interface RealtimePeer {
  /** The connection's own id: the same peer may be read again from its socket. */
  readonly id: string;
  readonly person: RealtimePerson;
  /** By topic (`issue:OPS-1`). */
  joined: Record<string, Joined>;
  send(frame: ServerFrame): void;
}

/** Every open connection of the app's host. */
export interface RealtimePeers {
  all(): Iterable<RealtimePeer>;
  /** Keeps what the peer joined: a host that sleeps writes it on the socket. */
  save(peer: RealtimePeer): void;
}

/**
 * Asks the app's `authorize` action whether this person may join this instance of a channel:
 * true only on a reply of `true` or `{ allow: true }`.
 */
export type Authorize = (
  person: RealtimePerson,
  action: string,
  where: { ch: string; key?: string },
) => Promise<boolean>;

const REFUSALS: Record<RealtimeRefusal, string> = {
  not_declared: "This channel is not declared by the app.",
  forbidden: "You may not do this on this channel.",
  malformed: "The frame is not one of realtime/1.",
  too_large: "This is larger than realtime/1 allows.",
  too_many: `A connection joins at most ${realtimeLimits.joined} channels.`,
  not_joined: "Join the channel first.",
  unavailable: "The app could not decide; try again.",
};

/** The app's own message: whether the data fits, as host-api/1 checks it. */
export function realtimeDataFits(data: unknown): boolean {
  return byteLength(JSON.stringify(data ?? null)) <= realtimeLimits.message_bytes;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export class RealtimeHub {
  readonly #channels: Record<string, RealtimeChannelRule>;
  readonly #peers: RealtimePeers;
  readonly #authorize: Authorize | undefined;

  constructor(
    channels: Record<string, RealtimeChannelRule>,
    peers: RealtimePeers,
    authorize?: Authorize,
  ) {
    this.#channels = channels;
    this.#peers = peers;
    this.#authorize = authorize;
  }

  /** Answers one frame of a page. Never throws: a bad frame gets an `error` frame. */
  async receive(peer: RealtimePeer, text: string): Promise<void> {
    if (byteLength(text) > realtimeLimits.frame_bytes) return refuse(peer, "too_large");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return refuse(peer, "malformed");
    }
    const frame = ClientFrame.safeParse(parsed);
    if (!frame.success) return refuse(peer, "malformed");
    const f = frame.data;
    if (f.t === "ping") return peer.send({ t: "pong" });
    const where = f.key === undefined ? { ch: f.ch } : { ch: f.ch, key: f.key };
    const rule = this.#channels[f.ch];
    if (rule === undefined) return refuse(peer, "not_declared", where);
    const topic = topicOf(f.ch, f.key);
    switch (f.t) {
      case "join": {
        if (!peer.person.levels.includes(rule.access)) return refuse(peer, "forbidden", where);
        const state: Json = rule.presence ? (f.presence ?? {}) : null;
        if (byteLength(JSON.stringify(state)) > realtimeLimits.presence_bytes)
          return refuse(peer, "too_large", where);
        if (!(topic in peer.joined) && Object.keys(peer.joined).length >= realtimeLimits.joined)
          return refuse(peer, "too_many", where);
        if (rule.authorize !== undefined) {
          let allowed = false;
          try {
            allowed = (await this.#authorize?.(peer.person, rule.authorize, where)) ?? false;
          } catch {
            return refuse(peer, "unavailable", where);
          }
          if (!allowed) return refuse(peer, "forbidden", where);
        }
        peer.joined[topic] = { ...where, state };
        this.#peers.save(peer);
        if (!rule.presence) return peer.send({ t: "joined", ...where });
        const members = this.members(topic);
        peer.send({ t: "joined", ...where, members });
        this.#broadcast(topic, { t: "presence", ...where, members }, peer);
        return;
      }
      case "leave": {
        if (!(topic in peer.joined)) return;
        delete peer.joined[topic];
        this.#peers.save(peer);
        if (rule.presence)
          this.#broadcast(topic, { t: "presence", ...where, members: this.members(topic) });
        return;
      }
      case "presence": {
        const joined = peer.joined[topic];
        if (joined === undefined) return refuse(peer, "not_joined", where);
        if (!rule.presence) return refuse(peer, "forbidden", where);
        if (byteLength(JSON.stringify(f.state)) > realtimeLimits.presence_bytes)
          return refuse(peer, "too_large", where);
        joined.state = f.state;
        this.#peers.save(peer);
        this.#broadcast(topic, { t: "presence", ...where, members: this.members(topic) });
        return;
      }
      case "send": {
        if (!(topic in peer.joined)) return refuse(peer, "not_joined", where);
        if (rule.send === undefined || !peer.person.levels.includes(rule.send))
          return refuse(peer, "forbidden", where);
        if (!realtimeDataFits(f.data)) return refuse(peer, "too_large", where);
        const from = { id: peer.person.id, name: peer.person.name };
        this.#broadcast(
          topic,
          { t: "message", ...where, event: f.event, data: f.data, from },
          peer,
        );
        return;
      }
    }
  }

  /** The app's own message (host-api/1 `realtime.publish`): how many connections it reached. */
  publish(ch: string, key: string | undefined, event: string, data: Json): number {
    const where = key === undefined ? { ch } : { ch, key };
    return this.#broadcast(topicOf(ch, key), {
      t: "message",
      ...where,
      event,
      data: data ?? null,
      from: null,
    });
  }

  /** A connection closed: the others see the person leave the channels they were present on. */
  drop(peer: RealtimePeer): void {
    const topics = Object.entries(peer.joined);
    peer.joined = {};
    for (const [topic, joined] of topics) {
      if (!this.#channels[joined.ch]?.presence) continue;
      const where =
        joined.key === undefined ? { ch: joined.ch } : { ch: joined.ch, key: joined.key };
      this.#broadcast(topic, { t: "presence", ...where, members: this.members(topic) }, peer);
    }
  }

  /** Who is present on a topic: one entry per person (their latest state), by name then id. */
  members(topic: string): PresenceMember[] {
    const byPerson = new Map<string, PresenceMember>();
    for (const peer of this.#peers.all()) {
      const joined = peer.joined[topic];
      if (joined === undefined) continue;
      byPerson.set(peer.person.id, {
        id: peer.person.id,
        name: peer.person.name,
        state: joined.state ?? {},
      });
    }
    // Any case, then by id: the same order on every host, whatever its locale.
    const nameOf = (m: PresenceMember) => (m.name ?? m.id).toLowerCase();
    return [...byPerson.values()].sort(
      (a, b) => compare(nameOf(a), nameOf(b)) || compare(a.id, b.id),
    );
  }

  #broadcast(topic: string, frame: ServerFrame, except?: RealtimePeer): number {
    let delivered = 0;
    for (const peer of this.#peers.all()) {
      if (peer.id === except?.id || !(topic in peer.joined)) continue;
      try {
        peer.send(frame);
        delivered += 1;
      } catch {
        // A socket closing as the message goes: its close drops it.
      }
    }
    return delivered;
  }
}

function refuse(peer: RealtimePeer, code: RealtimeRefusal, where?: { ch: string; key?: string }) {
  peer.send({ t: "error", ...where, code, message: REFUSALS[code] });
}
