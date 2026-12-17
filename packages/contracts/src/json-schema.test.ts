import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { renderContractSchemas } from "./json-schema.ts";
import { FIXTURES } from "./testing.ts";

describe("committed JSON Schemas", () => {
  it.each(Object.entries(renderContractSchemas()))(
    "schemas/%s.schema.json matches the Zod source (bun run contracts:schemas)",
    (name, text) => {
      expect(readFileSync(join(FIXTURES, "..", "schemas", `${name}.schema.json`), "utf8")).toBe(
        text,
      );
    },
  );
});
