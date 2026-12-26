import type { RealtimeChannelRule } from "@stackforge/contracts/realtime";

import type { HandlerDefinition } from "../declarations.ts";
import type { Branded } from "../definition.ts";
import { quote } from "./columns.ts";

/*
 * What the engine and the pages know of the texts, without the code of Yjs: an app that has
 * none does not carry it.
 */

/** Where a `sharedText()` carries what the engine needs of it. */
export const SHARED_TEXT_CARRIED = Symbol.for("stackforge.shared-text");

export interface Carried {
  channel: string;
  rule: RealtimeChannelRule;
  table: string;
  saved: HandlerDefinition["run"] | undefined;
}

export const sharedTextOf = (definition: Branded): Carried | undefined =>
  (definition as { [SHARED_TEXT_CARRIED]?: Carried })[SHARED_TEXT_CARRIED];

/** The writes that delete the texts whose row is gone, after writes that delete rows. */
export function afterDeletes(
  texts: readonly { name: string; table: string }[],
): ((statements: readonly { sql: string }[]) => { sql: string; params: string[] }[]) | undefined {
  if (texts.length === 0) return undefined;
  return (statements) => {
    if (!statements.some(({ sql }) => /^\s*delete\s+from\s+(?!"?_sf_)/i.test(sql))) return [];
    return texts.flatMap(({ name, table }) => {
      const gone = `NOT EXISTS (SELECT 1 FROM ${quote(table)} WHERE "id" = d.key)`;
      return [
        {
          sql: `DELETE FROM _sf_text_update WHERE name = ? AND key IN (SELECT d.key FROM _sf_text AS d WHERE d.name = ? AND ${gone})`,
          params: [name, name],
        },
        {
          sql: `DELETE FROM _sf_text AS d WHERE d.name = ? AND ${gone}`,
          params: [name],
        },
      ];
    });
  };
}
