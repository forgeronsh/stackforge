// Rewrites the `files` list of bundle.json in each bundle folder given, from the files the folder
// holds. For the fixtures: edit a file of a bundle, then `bun run contracts:bundle-index <dir>...`.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { sha256 } from "../src/canonical.ts";
import { BUNDLE_INDEX, BUNDLE_SIGNATURE } from "../src/bundle/schema.ts";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

for (const dir of process.argv.slice(2)) {
  const indexPath = join(dir, BUNDLE_INDEX);
  const index = JSON.parse(readFileSync(indexPath, "utf8")) as Record<string, unknown>;
  const files = [];
  for (const path of walk(dir)) {
    const name = relative(dir, path).split(sep).join("/");
    if (name === BUNDLE_INDEX || name === BUNDLE_SIGNATURE) continue;
    const bytes = new Uint8Array(readFileSync(path));
    files.push({ path: name, size: bytes.byteLength, digest: await sha256(bytes) });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  writeFileSync(indexPath, `${JSON.stringify({ ...index, files }, null, 2)}\n`);
  console.log(`${indexPath}: ${files.length} files`);
}
