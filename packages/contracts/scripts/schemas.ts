// Writes schemas/<name>.schema.json from the Zod schemas of src/registry.ts; `--check` fails when
// a committed file differs, which CI runs through the contracts tests.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { renderContractSchemas } from "../src/json-schema.ts";

const root = join(import.meta.dirname, "..", "..", "..", "schemas");
const check = process.argv.includes("--check");
let stale = 0;
mkdirSync(root, { recursive: true });
for (const [name, text] of Object.entries(renderContractSchemas())) {
  const path = join(root, `${name}.schema.json`);
  let current = "";
  try {
    current = readFileSync(path, "utf8");
  } catch {
    current = "";
  }
  if (current === text) continue;
  stale += 1;
  if (check) console.error(`${path} is out of date: run bun run contracts:schemas`);
  else writeFileSync(path, text);
}
if (check && stale > 0) process.exit(1);
console.log(check ? "schemas: up to date" : `schemas: ${stale} written`);
