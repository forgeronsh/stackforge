import type { DocumentCode, DocumentOptions } from "./document-options.ts";
import { documentOperation, type DocumentDefinition } from "./runtime/document.ts";

export type { DocumentCode, DocumentOptions, DocumentRight } from "./document-options.ts";
export type { RichText } from "./runtime/document-text.ts";
export type { DocumentDefinition } from "./runtime/document.ts";

/*
 * A text that several people edit at once: the body of a page, the description of a task. It
 * belongs to a row of a table and goes away with it. Everyone's changes merge by themselves
 * (Yjs), also those made without a network. The page opens it with `useDocument`, and gives it to
 * an editor that speaks Yjs, such as Tiptap.
 */

/**
 * Declares it, in `documents/`:
 * `document({ name: "pages.body", description, access: "read", write: "write", table: "pages" })`.
 */
export function document<const T extends string>(
  options: DocumentOptions<T>,
  code: DocumentCode = {},
): DocumentDefinition {
  return documentOperation(options, code);
}
