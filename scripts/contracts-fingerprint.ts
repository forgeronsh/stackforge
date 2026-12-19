/**
 * The fingerprint of the contracts: sha256 over the JSON Schemas of `schemas/` (names and
 * bytes, in name order). The Builds service's image carries the fingerprint of the contracts it
 * was made with (`builder/contracts.sha256`, written by builder-context.ts, served by the
 * builder at GET /contracts), so that a builder older than the contracts shows.
 *
 *   bun scripts/contracts-fingerprint.ts          prints it
 *   bun scripts/contracts-fingerprint.ts --check <url-or-file>   exits 1 when it differs
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function contractsFingerprint(dir = join(root, "schemas")): string {
  const hash = createHash("sha256");
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()) {
    hash.update(`${name}\0`);
    hash.update(readFileSync(join(dir, name)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

if (import.meta.main) {
  const mine = contractsFingerprint();
  const at = process.argv.indexOf("--check");
  if (at === -1) {
    console.log(mine);
  } else {
    const where = process.argv[at + 1] ?? "";
    const theirs = (
      where.startsWith("http") ? await (await fetch(where)).text() : readFileSync(where, "utf8")
    ).trim();
    if (theirs !== mine) {
      console.error(`The builder was made with contracts ${theirs}, the repository has ${mine}.`);
      process.exit(1);
    }
    console.log("The builder matches the contracts.");
  }
}
