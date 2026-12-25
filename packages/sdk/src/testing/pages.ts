// The pages a test opens on the app's realtime channels (`app.join`): in memory, on the same
// RealtimeHub as the cloud, so a join is refused, a message is delivered and people are shown
// present exactly as for a real page.
import type { Json, PresenceMember, ServerFrame } from "@stackforge/contracts/realtime";
import {
  RealtimeHub,
  type Authorize,
  type RealtimePeer,
  type RealtimePerson,
} from "@stackforge/host-core";

import type { RealtimeChannel } from "../app.ts";
import { StackforgeError, type ErrorCode } from "../errors.ts";

export interface PageMessage {
  event: string;
  data: Json;
  /** Who sent it from their page; `null` for the app's own message. */
  from: { id: string; name: string | null } | null;
}

/** A page of the current person, connected to one channel. */
export interface TestPage {
  /** What the page received, oldest first. */
  readonly messages: readonly PageMessage[];
  /** Who the page sees present, on a presence channel. */
  readonly members: readonly PresenceMember[];
  /** Sends a message to the others, where the channel's `send` allows it. */
  send(event: string, data?: Json): Promise<void>;
  /** Replaces the person's presence state. */
  presence(state: Json): Promise<void>;
  /** Closes the page. */
  close(): void;
}

type Refused = Extract<ServerFrame, { t: "error" }>;

const CODES: Record<Refused["code"], ErrorCode> = {
  not_declared: "NOT_FOUND",
  forbidden: "FORBIDDEN",
  malformed: "INVALID_INPUT",
  too_large: "TOO_LARGE",
  too_many: "INVALID_INPUT",
  not_joined: "CONFLICT",
  unavailable: "UNAVAILABLE",
};

export class TestPages {
  readonly #peers = new Map<string, RealtimePeer>();
  readonly #hub: RealtimeHub;
  #opened = 0;

  constructor(channels: Record<string, RealtimeChannel>, authorize: Authorize) {
    this.#hub = new RealtimeHub(
      channels,
      { all: () => this.#peers.values(), save: () => undefined },
      authorize,
    );
  }

  /** The app publishes: how many pages it reached. */
  readonly publish = (ch: string, key: string | undefined, event: string, data: Json): number =>
    this.#hub.publish(ch, key, event, data);

  async open(
    person: RealtimePerson,
    channel: string,
    options: { key?: string; presence?: Json } = {},
  ): Promise<TestPage> {
    const messages: PageMessage[] = [];
    let members: PresenceMember[] = [];
    const refusals: Refused[] = [];
    this.#opened += 1;
    const peer: RealtimePeer = {
      id: `page_${this.#opened}`,
      person,
      joined: {},
      send: (sent) => {
        // Written as on the wire: a page never shares an object with the app or another page.
        const frame = structuredClone(sent);
        if (frame.t === "message")
          messages.push({ event: frame.event, data: frame.data, from: frame.from });
        else if (frame.t === "presence") members = frame.members;
        else if (frame.t === "joined") members = frame.members ?? [];
        else if (frame.t === "error") refusals.push(frame);
      },
    };
    const where = options.key === undefined ? { ch: channel } : { ch: channel, key: options.key };
    const say = async (frame: Record<string, unknown>) => {
      await this.#hub.receive(peer, JSON.stringify({ ...frame, ...where }));
      const refused = refusals.pop();
      if (refused !== undefined) throw new StackforgeError(CODES[refused.code], refused.message);
    };
    const close = () => {
      this.#hub.drop(peer);
      this.#peers.delete(peer.id);
    };
    this.#peers.set(peer.id, peer);
    try {
      await say({
        t: "join",
        ...(options.presence === undefined ? {} : { presence: options.presence }),
      });
    } catch (error) {
      close();
      throw error;
    }
    return {
      messages,
      get members() {
        return members;
      },
      send: (event, data = null) => say({ t: "send", event, data }),
      presence: (state) => say({ t: "presence", state }),
      close,
    };
  }
}
