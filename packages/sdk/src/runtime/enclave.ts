import type { OpResult } from "@stackforge/contracts/host-api";
import type { z } from "zod";

import type { EnclaveClient, TableRepo } from "../context.ts";
import type { TableDefinition } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { mask, type Sealed, type SealedField, sealedField } from "../sealed.ts";
import { decode, shapeOf } from "./codec.ts";
import type { HostSession } from "./host.ts";

/** `ctx.enclave`: `rows` reads a table as the person may, so that what they do not see stays shut. */
export function enclaveClient(
  session: HostSession,
  rows: (table: string) => Pick<TableRepo<any>, "get">,
): EnclaveClient {
  const fieldOf = (table: TableDefinition, name: string): SealedField => {
    const schema: z.ZodType | undefined = shapeOf(table.row)?.[name];
    const field = sealedField(schema);
    if (field === undefined)
      throw new StackforgeError(
        "INTERNAL",
        `\`${table.name}.${name}\` is no field declared with \`sealed()\`.`,
      );
    return field;
  };
  const client = {
    seal: async (table: TableDefinition, values: Record<string, unknown>) => {
      const out: Record<string, Sealed | null> = {};
      const texts: Record<string, string> = {};
      const masks: Record<string, string> = {};
      for (const [name, value] of Object.entries(values)) {
        const field = fieldOf(table, name);
        if (value === undefined) continue;
        if (value === null) {
          out[name] = null;
          continue;
        }
        const read = field.value.safeParse(value);
        // Its message could hold the value: only the field is named.
        if (!read.success)
          throw new StackforgeError("INVALID_INPUT", `\`${name}\` is not what the app expects.`, {
            issues: [{ path: [name], message: "This value is not valid." }],
          });
        texts[name] = JSON.stringify(read.data);
        masks[name] = mask(read.data, field);
      }
      if (Object.keys(texts).length === 0) return out;
      const args = { table: table.name, values: texts };
      const given = await session.call<OpResult<"enclave.seal">>("enclave.seal", null, args);
      for (const [name, sealed] of Object.entries(given.sealed))
        out[name] = { masked: masks[name] ?? "••••", sealed };
      return out;
    },
    open: async (
      table: TableDefinition,
      id: string,
      names: readonly string[],
      { why }: { why: string },
    ) => {
      const asked = names.map((name) => [name, fieldOf(table, name)] as const);
      await rows(table.name).get(id);
      const args = { table: table.name, id, fields: [...names], why };
      const { values } = await session.call<OpResult<"enclave.open">>("enclave.open", null, args);
      const out: Record<string, unknown> = {};
      for (const [name, field] of asked) {
        const text = values[name];
        if (text === undefined)
          throw new StackforgeError(
            "PRECONDITION_FAILED",
            `This row of \`${table.name}\` is not saved yet: open it in another action.`,
          );
        out[name] = text === null ? null : decode(JSON.parse(text), field.value, true);
      }
      return out;
    },
  };
  return client as unknown as EnclaveClient;
}
