/// <reference lib="dom" />
/*
 * The page's side of a `sharedText()`: a copy of the text (Yjs) that the editor changes, kept
 * the same as the app's. What the person writes is sent a few times a second to the text's
 * action; what others write arrives on its realtime channel. Without a network the person keeps
 * writing, and everything is sent once it is back: a change sent twice counts once.
 */

import type { Json, PresenceMember } from "@stackforge/contracts/realtime";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  modifyAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";

import { fromBase64, toBase64 } from "../runtime/base64.ts";
import { TEXT_EVENTS, channelOf } from "../runtime/shared-text-channel.ts";
import { ApiError, action } from "./client.ts";
import { membersOf, realtime, type RealtimeFrame, type Where } from "./realtime.ts";

export type SharedTextStatus =
  /** Not read yet. */
  | "loading"
  /** Everything the person wrote is in the app. */
  | "saved"
  | "saving"
  /** The app does not answer: it is tried again, and nothing written is lost meanwhile. */
  | "offline"
  /** The app refuses what was written (`error` says why): it is only in this page. */
  | "refused"
  /** The text is gone, or no longer shared with this person. */
  | "closed";

export interface SharedTextState {
  status: SharedTextStatus;
  /** Whether this person may write. */
  write: boolean;
  /** Who has it open, this person included. */
  people: PresenceMember[];
  error: Error | undefined;
}

/** How a page reaches its app; a test gives its own. */
export interface SharedTextTransport {
  call(input: Record<string, unknown>, init: { keepalive?: boolean }): Promise<unknown>;
  subscribe(where: Where, listener: (frame: RealtimeFrame) => void): () => void;
  send(where: Where, event: string, data: Json): void;
}

export interface SharedTextDelays {
  /** Between two sendings while others have it open. */
  together: number;
  /** The same, alone: nobody waits for it. */
  alone: number;
  cursor: number;
  /** A message may be lost: what the app has is read again. */
  refresh: number;
  /** The first wait after a failure; it doubles, up to thirty seconds. */
  retry: number;
}

const DELAYS: SharedTextDelays = {
  together: 300,
  alone: 1000,
  cursor: 100,
  refresh: 60_000,
  retry: 1000,
};
const MAX_RETRY_MS = 30_000;
/** What a browser still sends of a page that closes. */
const KEEPALIVE_BYTES = 60_000;

/** The colours of the cursors: dark enough for white text on them. */
const COLORS = [
  "#c2410c",
  "#1d4ed8",
  "#15803d",
  "#a21caf",
  "#b91c1c",
  "#0f766e",
  "#6d28d9",
  "#a16207",
];
const colorOf = (id: string): string => {
  let sum = 0;
  for (const letter of id) sum = (sum * 31 + letter.charCodeAt(0)) % 65_521;
  return COLORS[sum % COLORS.length]!;
};

const JOIN_REFUSED: ReadonlySet<string> = new Set(["forbidden", "unavailable", "too_many"]);

const codeOf = (error: unknown): string | undefined =>
  error instanceof ApiError ? error.code : undefined;

interface Opened {
  write: boolean;
  update: string;
  key: string;
}

export class SharedTextConnection {
  readonly doc = new Y.Doc();
  /** Where everyone's cursor is, as the editors for Yjs expect it. */
  readonly awareness = new Awareness(this.doc);
  readonly #channel: string;
  readonly #id: string;
  readonly #transport: SharedTextTransport;
  readonly #delays: SharedTextDelays;
  readonly #changed: (state: SharedTextState) => void;
  #state: SharedTextState = { status: "loading", write: false, people: [], error: undefined };
  #key: string | undefined;
  #leave: (() => void) | undefined;
  /** What the person wrote and the app does not have yet. */
  #pending: Uint8Array[] = [];
  #sending: Uint8Array | undefined;
  #reading = false;
  #readAgain = false;
  #failures = 0;
  #done = false;
  #sendTimer: ReturnType<typeof setTimeout> | undefined;
  #readTimer: ReturnType<typeof setTimeout> | undefined;
  #cursorTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #refreshTimer: ReturnType<typeof setInterval>;
  /** Whose cursor each client of Yjs is. */
  readonly #owners = new Map<number, string>();

  constructor(
    name: string,
    id: string,
    transport: SharedTextTransport,
    changed: (state: SharedTextState) => void = () => undefined,
    delays: Partial<SharedTextDelays> = {},
  ) {
    this.#channel = channelOf(name);
    this.#id = id;
    this.#transport = transport;
    this.#changed = changed;
    this.#delays = { ...DELAYS, ...delays };
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      this.#pending.push(update);
      this.#say({ status: this.#state.status === "saved" ? "saving" : this.#state.status });
      this.#sendSoon();
    });
    this.awareness.on("update", (_: unknown, origin: unknown) => {
      if (origin !== this) this.#cursorSoon();
    });
    this.#refreshTimer = setInterval(() => {
      if (this.#together) void this.read();
    }, this.#delays.refresh);
    void this.read();
  }

  get state(): SharedTextState {
    return this.#state;
  }

  /** Reads what this page does not have yet. */
  async read(): Promise<void> {
    if (this.#done) return;
    if (this.#reading) {
      this.#readAgain = true;
      return;
    }
    this.#reading = true;
    this.#readAgain = false;
    clearTimeout(this.#readTimer);
    this.#readTimer = undefined;
    try {
      const have = toBase64(Y.encodeStateVector(this.doc));
      const opened = (await this.#transport.call({ do: "open", id: this.#id, have }, {})) as Opened;
      if (this.#done) return;
      Y.applyUpdate(this.doc, fromBase64(opened.update), this);
      // An app that answers here and refuses what is written is not asked faster and faster.
      if (!this.#waiting) this.#failures = 0;
      this.#say({
        write: opened.write,
        ...(this.#stillRefused(opened.write)
          ? {}
          : { status: this.#settled(opened.write), error: undefined }),
      });
      this.#listen(opened.key);
      this.#sendSoon();
    } catch (error) {
      this.#failed(error, "open");
    } finally {
      this.#reading = false;
      if (this.#readAgain) void this.read();
    }
  }

  /** Sends now what waits; `leaving` when the page may close before the answer. */
  async flush(leaving = false): Promise<void> {
    clearTimeout(this.#sendTimer);
    this.#sendTimer = undefined;
    if (this.#pending.length === 0 || !this.#state.write) return;
    if (this.#sending !== undefined && !leaving) return;
    const update = Y.mergeUpdates([
      // The page may close on a sending without an answer: it goes again with the rest.
      ...(this.#sending === undefined ? [] : [this.#sending]),
      ...this.#pending,
    ]);
    this.#pending = [];
    this.#sending = update;
    if (!this.#done) this.#say({ status: "saving" });
    try {
      await this.#transport.call(
        { do: "edit", id: this.#id, update: toBase64(update) },
        leaving && update.length * (4 / 3) < KEEPALIVE_BYTES ? { keepalive: true } : {},
      );
      if (this.#sending === update) this.#sending = undefined;
      this.#failures = 0;
      if (!this.#done && this.#sending === undefined)
        this.#say({ status: this.#settled(true), error: undefined });
      this.#sendSoon();
    } catch (error) {
      if (this.#sending === update) this.#sending = undefined;
      this.#pending.unshift(update);
      this.#failed(error, "edit");
    }
  }

  /** Whether closing the page now would lose something the person wrote. */
  get unsaved(): boolean {
    // What an editor changes for someone who only reads is not theirs to keep.
    if (!this.#state.write && this.#state.status !== "refused") return false;
    return this.#waiting;
  }

  get #waiting(): boolean {
    return this.#pending.length > 0 || this.#sending !== undefined;
  }

  /** Sends what waits, takes the person's cursor away and stops. */
  close(): void {
    if (this.#done) return;
    this.awareness.setLocalState(null);
    this.#sendCursor();
    void this.flush(true);
    this.#stop();
    this.awareness.destroy();
    this.doc.destroy();
  }

  get #together(): boolean {
    return this.#state.people.length > 1;
  }

  #stop(): void {
    this.#done = true;
    clearInterval(this.#refreshTimer);
    for (const timer of [this.#sendTimer, this.#readTimer, this.#cursorTimer]) clearTimeout(timer);
    this.#leave?.();
    this.#leave = undefined;
  }

  #say(change: Partial<SharedTextState>): void {
    const next = { ...this.#state, ...change };
    const keys = Object.keys(change) as (keyof SharedTextState)[];
    if (keys.every((key) => next[key] === this.#state[key])) return;
    this.#state = next;
    this.#changed(next);
  }

  #settled(write: boolean): SharedTextStatus {
    return write && this.#waiting ? "saving" : "saved";
  }

  /** A text that is too long stays so; a right that is back lets everything go again. */
  #stillRefused(write: boolean): boolean {
    const { status, error } = this.#state;
    return status === "refused" && !(write && codeOf(error) === "FORBIDDEN");
  }

  #sendSoon(): void {
    const { status, write } = this.#state;
    if (this.#done || this.#sendTimer !== undefined || this.#sending !== undefined) return;
    if (this.#pending.length === 0 || !write || (status !== "saving" && status !== "saved")) return;
    this.#sendTimer = setTimeout(
      () => void this.flush(),
      this.#together ? this.#delays.together : this.#delays.alone,
    );
  }

  #failed(given: unknown, doing: "open" | "edit"): void {
    if (this.#done) return;
    const error = given instanceof Error ? given : new Error(String(given));
    const code = codeOf(error);
    if (code === "NOT_FOUND" || (code === "FORBIDDEN" && doing === "open")) {
      this.#say({ status: "closed", write: false, people: [], error });
      this.#stop();
      return;
    }
    if (code === "FORBIDDEN" || code === "TOO_LARGE" || code === "INVALID_INPUT") {
      this.#say({ status: "refused", error });
      if (code !== "FORBIDDEN") return;
      // The right to write may be gone, or the whole text: it is read again below.
    } else this.#say({ status: this.#state.status === "loading" ? "loading" : "offline", error });
    this.#readLater(Math.min(MAX_RETRY_MS, this.#delays.retry * 2 ** this.#failures));
    this.#failures += 1;
  }

  #readLater(wait: number): void {
    clearTimeout(this.#readTimer);
    // Not all at the same moment, when a server starts again.
    this.#readTimer = setTimeout(() => void this.read(), wait * (0.75 + Math.random() / 2));
  }

  #listen(key: string): void {
    if (this.#key === key) return;
    const leave = this.#leave;
    this.#key = key;
    this.#leave = this.#transport.subscribe({ channel: this.#channel, key }, (frame) => {
      if (!this.#done && this.#key === key) this.#receive(frame);
    });
    // After the other is joined, so that the page keeps its connection.
    leave?.();
  }

  #receive(frame: RealtimeFrame): void {
    const members = membersOf(frame);
    if (members !== undefined) this.#present(members);
    // What was written between the reading and the joining, or while the connection was lost.
    if (frame.t === "joined") void this.read();
    if (frame.t === "error" && JOIN_REFUSED.has(frame.code)) {
      // The text moved on meanwhile, or the host could not tell: ask again from the start.
      this.#leave?.();
      this.#leave = undefined;
      this.#key = undefined;
      this.#readLater(this.#delays.retry * 5);
    }
    if (frame.t !== "message") return;
    const { event, data, from } = frame;
    const { update } = (data ?? {}) as { update?: unknown };
    // Anyone who listens may send on the channel: only the app says what the text is.
    if (from === null && event === TEXT_EVENTS.moved) void this.read();
    if (from === null && event === TEXT_EVENTS.edit) {
      if (typeof update === "string") Y.applyUpdate(this.doc, fromBase64(update), this);
      // Too big for a message, or made after a change this page never got.
      if (typeof update !== "string" || this.doc.store.pendingStructs !== null) void this.read();
    }
    if (from !== null && event === TEXT_EVENTS.cursor && typeof update === "string")
      this.#point(from, update);
  }

  #point(from: { id: string; name: string | null }, update: string): void {
    try {
      // Who it is comes from the host, never from the page that sends it.
      const signed = modifyAwarenessUpdate(fromBase64(update), (state: unknown) => {
        if (typeof state !== "object" || state === null) return null;
        const user = { id: from.id, name: from.name ?? "", color: colorOf(from.id) };
        return { ...state, user };
      });
      applyAwarenessUpdate(this.awareness, signed, this);
      for (const [client, state] of this.awareness.getStates())
        if (client !== this.doc.clientID)
          this.#owners.set(client, (state["user"] as { id: string }).id);
    } catch {
      // Not a cursor: a page may send anything.
    }
  }

  #present(members: PresenceMember[]): void {
    const before = new Set(this.#state.people.map(({ id }) => id));
    this.#say({ people: members });
    const here = new Set(members.map(({ id }) => id));
    const gone = [...this.#owners]
      .filter(([, owner]) => !here.has(owner))
      .map(([client]) => client);
    for (const client of gone) this.#owners.delete(client);
    if (gone.length > 0) removeAwarenessStates(this.awareness, gone, this);
    // Someone who just came does not know where the others are.
    if (members.some(({ id }) => !before.has(id))) this.#cursorSoon();
  }

  #cursorSoon(): void {
    if (this.#done || this.#cursorTimer !== undefined || !this.#together) return;
    this.#cursorTimer = setTimeout(() => {
      this.#cursorTimer = undefined;
      this.#sendCursor();
    }, this.#delays.cursor);
  }

  #sendCursor(): void {
    if (this.#key === undefined || !this.#together) return;
    const update = toBase64(encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
    this.#transport.send({ channel: this.#channel, key: this.#key }, TEXT_EVENTS.cursor, {
      update,
    });
  }
}

/** A connection of this page to the text `id` of the app's `sharedText()` named `name`. */
export function connectSharedText(
  name: string,
  id: string,
  changed: (state: SharedTextState) => void,
): SharedTextConnection {
  const connection = new SharedTextConnection(
    name,
    id,
    {
      call: (input, init) => action(name, input, init),
      subscribe: (where, listener) => realtime().subscribe(where, listener),
      send: (where, event, data) => realtime().send(where, event, data),
    },
    changed,
  );
  const seen = () => {
    if (document.visibilityState === "hidden") void connection.flush(true);
    else void connection.read();
  };
  const online = () => void connection.read();
  // The browser asks before it closes a page whose text could not be sent.
  const leaving = (event: BeforeUnloadEvent) => {
    if (!connection.unsaved) return;
    if (connection.state.status === "saving") void connection.flush(true);
    else event.preventDefault();
  };
  document.addEventListener("visibilitychange", seen);
  window.addEventListener("online", online);
  window.addEventListener("beforeunload", leaving);
  connection.doc.on("destroy", () => {
    document.removeEventListener("visibilitychange", seen);
    window.removeEventListener("online", online);
    window.removeEventListener("beforeunload", leaving);
  });
  return connection;
}
