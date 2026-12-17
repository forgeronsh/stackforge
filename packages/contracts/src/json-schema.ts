import { z } from "zod";

import { CONTRACT_SCHEMAS } from "./registry.ts";

/**
 * Zod writes an integer literal (`z.literal(4)`) as `{ "type": "number", "const": 4 }`. Rust then
 * reads it as a float and writes it back as `4.0`, which breaks the canonical bytes a digest is
 * taken over: an integer constant is an integer.
 */
function integerConstants(ctx: { jsonSchema: Record<string, unknown> }): void {
  const schema = ctx.jsonSchema;
  if (schema.type === "number" && Number.isInteger(schema.const)) schema.type = "integer";
  if (
    schema.type === "number" &&
    Array.isArray(schema.enum) &&
    schema.enum.every((v) => Number.isInteger(v))
  ) {
    schema.type = "integer";
  }
}

/** The committed JSON Schema of each contract, as text, keyed by contract name. */
export function renderContractSchemas(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(CONTRACT_SCHEMAS).map(([name, schema]) => {
      const json = z.toJSONSchema(schema, {
        target: "draft-2020-12",
        io: "input",
        unrepresentable: "throw",
        override: integerConstants,
      });
      return [name, `${JSON.stringify(json, null, 2)}\n`];
    }),
  );
}
