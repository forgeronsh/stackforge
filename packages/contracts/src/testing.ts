// Helpers for the tests of this package: read the fixtures at the root of the repository.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const FIXTURES = join(import.meta.dirname, "..", "..", "..", "fixtures");

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** The JSON files of a fixtures folder, by name without extension. */
export function jsonCases(dir: string): [string, unknown][] {
  return readdirSync(join(FIXTURES, dir))
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => [name.replace(/\.json$/, ""), readJson(join(FIXTURES, dir, name))]);
}

/** The sub-folders of a fixtures folder. */
export function folderCases(dir: string): string[] {
  return readdirSync(join(FIXTURES, dir))
    .filter((name) => statSync(join(FIXTURES, dir, name)).isDirectory())
    .sort();
}

/** Every file of a bundle folder, keyed by its path inside the bundle. */
export function readBundleFolder(dir: string): Map<string, Uint8Array<ArrayBuffer>> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.set(relative(dir, path).split(sep).join("/"), new Uint8Array(readFileSync(path)));
    }
  };
  walk(dir);
  return files;
}
