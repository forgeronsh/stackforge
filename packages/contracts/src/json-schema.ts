import { z } from "zod";

import { CONTRACT_SCHEMAS } from "./registry.ts";

/** The committed JSON Schema of each contract, as text, keyed by contract name. */
export function renderContractSchemas(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(CONTRACT_SCHEMAS).map(([name, schema]) => {
      const json = z.toJSONSchema(schema, {
        target: "draft-2020-12",
        io: "input",
        unrepresentable: "throw",
      });
      return [name, `${JSON.stringify(json, null, 2)}\n`];
    }),
  );
}
