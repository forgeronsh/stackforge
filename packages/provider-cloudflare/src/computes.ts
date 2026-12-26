/**
 * Forgeron Cloud's boxes of `compute()`: one Durable Object per compute and, with it, one
 * container, so one fresh machine that runs one script without Internet. The App Host opens it,
 * fills it, looks at it until the script is over, takes what it left and closes it
 * (`compute-driver.ts`). A machine is paid by the second: one the App Host no longer looks at stops
 * by itself.
 */
import { DurableObject } from "cloudflare:workers";

import { readEnd, type BoxEnd } from "./compute-box.ts";

/** `seconds`: how long the machine has been up, which is what it costs. */
export type BoxLook = (BoxEnd | { state: "running" }) & { seconds: number };

/** The machine of a box: a container, or its stand-in in the tests. */
export interface Machine {
  start(): void;
  running(): boolean;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  destroy(): Promise<void>;
}

/** The time a box may take to answer: a cold start pulls the image first. */
const START_MS = 120_000;
/** How long a box goes on without anyone looking at it. */
const UNSEEN_MS = 3 * 60_000;
/** The time the box has to say that the script is over, after its time is up. */
const GRACE_MS = 30_000;
interface Kept {
  state: "filling" | "running" | "over";
  /** When its machine started, and when it stopped (ms). */
  began: number;
  ended?: number;
  /** The seconds of its machines before this one. */
  before?: number;
  /** When the App Host last looked. */
  seen: number;
  /** When the script must be over. */
  until?: number;
  end?: BoxEnd;
}

export class ComputeObject extends DurableObject {
  protected machine(): Machine {
    const { container } = this.ctx;
    if (container === undefined) throw new Error("This Durable Object has no container.");
    return {
      start: () => container.start({ enableInternet: false }),
      running: () => container.running,
      fetch: (path, init) => container.getTcpPort(8080).fetch(`http://box${path}`, init),
      destroy: () => container.destroy(),
    };
  }

  #kept(): Kept | undefined {
    return this.ctx.storage.kv.get<Kept>("box");
  }

  #keep(kept: Kept): void {
    this.ctx.storage.kv.put("box", kept);
  }

  /**
   * Starts the machine: `new`, to fill then {@link go}. `known` when the script is already on its way:
   * the App Host that asked stopped meanwhile, and only has to look.
   */
  async open(): Promise<"new" | "known"> {
    const kept = this.#kept();
    if (kept !== undefined && kept.state !== "filling" && kept.end?.state !== "broken") {
      this.#keep({ ...kept, seen: Date.now() });
      return "known";
    }
    const machine = this.machine();
    if (machine.running()) await machine.destroy();
    const now = Date.now();
    this.#keep({ state: "filling", began: now, seen: now, before: this.#seconds(kept) });
    // First: whatever happens next, the machine stops.
    await this.ctx.storage.setAlarm(now + UNSEEN_MS);
    machine.start();
    for (;;) {
      try {
        await (await machine.fetch("/status")).arrayBuffer();
        return "new";
      } catch (error) {
        if (Date.now() > now + START_MS) throw error;
        await scheduler.wait(250);
      }
    }
  }

  /** Puts a file in the folder of the script: `script` is the script itself. */
  async put(
    name: { script: true } | { file: string },
    body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>,
    size: number,
  ): Promise<void> {
    this.#see();
    const path = "script" in name ? "/script" : `/files/${encodeURIComponent(name.file)}`;
    const sent = await this.machine().fetch(path, {
      method: "PUT",
      body: body instanceof Uint8Array ? body : body.pipeThrough(new FixedLengthStream(size)),
    });
    await sent.arrayBuffer();
    if (!sent.ok) throw new Error(`The box refused a file (${sent.status}).`);
  }

  /** Starts the script, stopped after that many seconds. */
  async go(seconds: number): Promise<void> {
    const kept = this.#kept();
    if (kept?.state !== "filling") throw new Error("The box is not open.");
    const asked = await this.machine().fetch(`/run?seconds=${seconds}`, { method: "POST" });
    await asked.arrayBuffer();
    if (!asked.ok) throw new Error(`The box did not start the script (${asked.status}).`);
    const now = Date.now();
    this.#keep({ ...kept, state: "running", seen: now, until: now + seconds * 1000 });
  }

  /** Where the script is. */
  async look(): Promise<BoxLook> {
    const kept = this.#see();
    if (kept === undefined || kept.state === "filling")
      return { state: "broken", error: "The box is gone.", seconds: this.#seconds(kept) };
    if (kept.end !== undefined) return { ...kept.end, seconds: this.#seconds(kept) };
    const end = await this.#ask(kept);
    if (end === null) return { state: "running", seconds: this.#seconds(kept) };
    // A result waits in the machine until it is taken; nothing else keeps it up.
    const over: Kept = { ...kept, state: "over", end };
    if (end.state !== "done") {
      await this.machine().destroy();
      over.ended = Date.now();
    }
    this.#keep(over);
    return { ...end, seconds: this.#seconds(over) };
  }

  async #ask(kept: Kept): Promise<BoxEnd | null> {
    const late = kept.until !== undefined && Date.now() > kept.until + GRACE_MS;
    if (!this.machine().running())
      return { state: "broken", error: "The machine stopped during it." };
    let end: BoxEnd | null;
    try {
      end = readEnd(await (await this.machine().fetch("/status")).json());
    } catch (error) {
      end = late ? { state: "broken", error: String(error) } : null;
    }
    return end ?? (late ? { state: "failed", reason: "timeout", error: "", log: "" } : null);
  }

  /** A file the script left; null when it is not there. */
  async file(name: string): Promise<ReadableStream<Uint8Array> | null> {
    this.#see();
    const answer = await this.machine().fetch(`/files/${encodeURIComponent(name)}`);
    if (answer.ok) return answer.body;
    await answer.arrayBuffer();
    return null;
  }

  /** Stops the machine and forgets the compute; gives the seconds it was up. */
  async close(): Promise<number> {
    const kept = this.#kept();
    if (kept !== undefined && kept.ended === undefined) await this.machine().destroy();
    const seconds = this.#seconds(kept);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return seconds;
  }

  /** Stops a machine nobody looks at any more. */
  override async alarm(): Promise<void> {
    const kept = this.#kept();
    if (kept === undefined || kept.ended !== undefined) return;
    const late = kept.until !== undefined && Date.now() > kept.until + UNSEEN_MS;
    if (!late && Date.now() < kept.seen + UNSEEN_MS)
      return this.ctx.storage.setAlarm(kept.seen + UNSEEN_MS);
    await this.machine().destroy();
    const end: BoxEnd = { state: "broken", error: "Nobody waited for it any more." };
    this.#keep({ ...kept, state: "over", ended: Date.now(), end });
  }

  #see(): Kept | undefined {
    const kept = this.#kept();
    if (kept === undefined) return undefined;
    const seen = { ...kept, seen: Date.now() };
    this.#keep(seen);
    return seen;
  }

  #seconds(kept: Kept | undefined): number {
    if (kept === undefined) return 0;
    const { began, ended = Date.now(), before = 0 } = kept;
    return before + Math.ceil((ended - began) / 1000);
  }
}
