import type { RealtimeChannelRule } from "@stackforge/contracts/realtime";

import type { HandlerDefinition } from "../declarations.ts";
import type { Branded } from "../definition.ts";
import { quote } from "./columns.ts";

/*
 * What the engine and the pages know of the documents, without the code of Yjs: an app that has
 * none does not carry it.
 */

/** Where a `document()` carries what the engine needs of it. */
export const DOCUMENT_CARRIED = Symbol.for("stackforge.document");

export interface Carried {
  channel: string;
  rule: RealtimeChannelRule;
  table: string;
  saved: HandlerDefinition["run"] | undefined;
}

export const documentOf = (definition: Branded): Carried | undefined =>
  (definition as { [DOCUMENT_CARRIED]?: Carried })[DOCUMENT_CARRIED];

/** What is said on the channel of a document: by the app (`edit`, `moved`), by a page (`cursor`). */
export const DOCUMENT_EVENTS = { edit: "edit", moved: "moved", cursor: "cursor" } as const;

/** `pages.body` is told on the channel `pages-body`. */
export function channelOf(name: string): string {
  if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(name) || name.length > 40)
    throw new TypeError(
      `A document is named \`module.name\`, in lowercase and dashes, 40 characters at most: not \`${name}\`.`,
    );
  return name.replace(".", "-");
}

/** Who listens to an epoch was allowed to; the next one is asked again. */
export const topicKey = (id: string, epoch: number): string => `${epoch}.${id}`;

/** The writes that delete the documents whose row is gone, after writes that delete rows. */
export function afterDeletes(
  documents: readonly { name: string; table: string }[],
): ((statements: readonly { sql: string }[]) => { sql: string; params: string[] }[]) | undefined {
  if (documents.length === 0) return undefined;
  return (statements) => {
    if (!statements.some(({ sql }) => /^\s*delete\s+from\s+(?!"?_sf_)/i.test(sql))) return [];
    return documents.flatMap(({ name, table }) => {
      const gone = `NOT EXISTS (SELECT 1 FROM ${quote(table)} WHERE "id" = d.key)`;
      return [
        {
          sql: `DELETE FROM _sf_doc_update WHERE document = ? AND key IN (SELECT d.key FROM _sf_doc AS d WHERE d.document = ? AND ${gone})`,
          params: [name, name],
        },
        {
          sql: `DELETE FROM _sf_doc AS d WHERE d.document = ? AND ${gone}`,
          params: [name],
        },
      ];
    });
  };
}
