import type { SharedTextCode, SharedTextOptions } from "./shared-text-options.ts";
import { sharedTextOperation, type SharedTextDefinition } from "./runtime/shared-text.ts";

export type { SharedTextCode, SharedTextOptions, SharedTextRight } from "./shared-text-options.ts";
export type { RichText } from "./runtime/rich-text.ts";
export type { SharedTextDefinition } from "./runtime/shared-text.ts";

/*
 * A text that several people edit at once: the body of a page, the description of a task. It
 * belongs to a row of a table and goes away with it. Everyone's changes merge by themselves
 * (Yjs), also those made without a network. The page opens it with `useSharedText`, and gives it to
 * an editor that speaks Yjs, such as Tiptap.
 */

/**
 * Declares it, in `texts/`:
 * `sharedText({ name: "pages.body", description, access: "read", write: "write", table: "pages" })`.
 */
export function sharedText<const T extends string>(
  options: SharedTextOptions<T>,
  code: SharedTextCode = {},
): SharedTextDefinition {
  return sharedTextOperation(options, code);
}
