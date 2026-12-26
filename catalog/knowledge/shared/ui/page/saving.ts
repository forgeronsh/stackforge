// Saves the text while it is written: a pause of a second, ten at most. What someone else saved
// meanwhile is shown at once, unless this person has words of their own to save: then they choose.
import { ApiError, action, query } from "@stackforge/sdk/pages";
import type { Node as Doc } from "@tiptap/pm/model";

import type { getPage, writePage } from "../../../modules/pages/index.ts";

export type Saving = "saved" | "writing" | "offline" | "conflict" | "refused";

export interface SaverOptions {
  page: string;
  revision: number;
  onState: (state: Saving, why?: string) => void;
  /** The text `doc` is now the revision `revision` of the page. */
  onSaved: (revision: number, doc: Doc) => void;
  save?: (input: { page: string; revision: number; content: Doc }) => Promise<{ revision: number }>;
  latest?: (page: string) => Promise<number>;
}

/** The text without the empty line the editor keeps at its end. */
const bare = (doc: Doc): Doc =>
  doc.childCount > 1 && doc.lastChild!.isTextblock && doc.lastChild!.content.size === 0
    ? doc.cut(0, doc.content.size - doc.lastChild!.nodeSize)
    : doc;
/** Whether two texts say the same: opening a page adds a line to it, that is no change. */
export const sameText = (a: Doc, b: Doc): boolean => bare(a).eq(bare(b));

const PAUSE = 1000;
const LONGEST = 10_000;
const RETRY = 5000;

type Content = NonNullable<Parameters<typeof action<typeof writePage>>[1]>["content"];
const send: NonNullable<SaverOptions["save"]> = ({ page, revision, content }) =>
  action<typeof writePage>("pages.write", { page, revision, content: content.toJSON() as Content });
const read = async (page: string): Promise<number> =>
  (await query<typeof getPage>("pages.get", { page })).revision;

export class Saver {
  revision: number;
  #options: SaverOptions;
  #doc: Doc | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #since = 0;
  #sending: Promise<void> | null = null;
  #stopped = false;

  constructor(options: SaverOptions) {
    this.#options = options;
    this.revision = options.revision;
  }

  /** Words not saved yet, or on their way. */
  get busy(): boolean {
    return this.#doc !== null || this.#sending !== null;
  }

  changed(doc: Doc): void {
    if (this.#doc === null) this.#since = Date.now();
    this.#doc = doc;
    if (this.#stopped) return;
    this.#options.onState("writing");
    this.#wait(Math.min(PAUSE, Math.max(0, this.#since + LONGEST - Date.now())));
  }

  #wait(ms: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.flush(), ms);
  }

  /** Saves now what waits; done when nothing waits any more. */
  async flush(): Promise<void> {
    clearTimeout(this.#timer);
    if (this.#sending) await this.#sending;
    if (this.#doc === null || this.#stopped) return;
    this.#sending = this.#send(this.#doc);
    await this.#sending;
  }

  async #send(doc: Doc): Promise<void> {
    const { page, onState, onSaved } = this.#options;
    this.#doc = null;
    this.#since = Date.now();
    try {
      const { revision } = await (this.#options.save ?? send)({
        ...{ page, revision: this.revision, content: doc },
      });
      this.revision = revision;
      this.#sending = null;
      onSaved(revision, doc);
      if (this.#doc === null) onState("saved");
    } catch (error) {
      this.#sending = null;
      this.#doc ??= doc;
      if (!(error instanceof ApiError) || error.status >= 500) {
        onState("offline");
        this.#wait(RETRY);
        return;
      }
      this.#stopped = true;
      const latest = await (this.#options.latest ?? read)(page).catch(() => this.revision);
      if (error.code === "CONFLICT" && latest !== this.revision) onState("conflict");
      else onState("refused", error.message);
    }
  }

  /** Another text took the place of this one: what waited is dropped. */
  replaced(revision: number): void {
    clearTimeout(this.#timer);
    this.#doc = null;
    this.#stopped = false;
    this.revision = revision;
    this.#options.onState("saved");
  }

  /** Saves this person's text over the one that came meanwhile, which stays in the history. */
  async keepMine(): Promise<void> {
    this.revision = await (this.#options.latest ?? read)(this.#options.page);
    this.#stopped = false;
    await this.flush();
  }
}
