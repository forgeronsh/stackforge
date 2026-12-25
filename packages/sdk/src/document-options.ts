import type { AppTables, Context } from "./context.ts";
import type { RichText } from "./runtime/document-text.ts";

/** What a person may do with a document; false: not even open it. */
export type DocumentRight = "write" | "read" | false;

export interface DocumentOptions<T extends string = keyof AppTables & string> {
  /** `module.name`, lowercase and dashes: `pages.body`. */
  name: string;
  /** English, one sentence: what the text is. */
  description: string;
  /** The access level a person needs to read it. */
  access: string;
  /** The one they need to write in it. */
  write: string;
  /** The table whose rows have this text: a document has the id of its row. */
  table: T;
}

export interface DocumentCode {
  /**
   * What this person may do with this one, when their access level is not enough to tell: a page
   * shared with a few. It never gives more than the levels do. Call `recheck` when the answer
   * changes.
   */
  open?: (document: { id: string }, ctx: Context) => Promise<DocumentRight> | DocumentRight;
  /** What a document holds before anyone wrote in it: the text of a template, an older field. */
  start?: (document: { id: string }, ctx: Context) => Promise<RichText | null> | RichText | null;
  /**
   * Runs a few seconds after a change, and every ten seconds at most while people write: the
   * place to keep the plain text for the search, or a version. `people` are those who wrote.
   */
  saved?: (document: { id: string; people: string[] }, ctx: Context) => Promise<void> | void;
}
