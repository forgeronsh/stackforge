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
