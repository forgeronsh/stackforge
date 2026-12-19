import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { BackupStore } from "./backup.ts";
import { keepCode, readCode } from "./code.ts";

const fixture = new URL("../../../fixtures/bundle/valid/notes/", import.meta.url).pathname;

function read(dir: string, prefix = ""): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      for (const [k, v] of read(path, `${prefix}${name}/`)) files.set(k, v);
    } else files.set(`${prefix}${name}`, new Uint8Array(readFileSync(path)));
  }
  return files;
}

const memory = (): BackupStore & { kept: Map<string, Uint8Array<ArrayBuffer>> } => {
  const kept = new Map<string, Uint8Array<ArrayBuffer>>();
  return {
    kept,
    put: async (key, bytes) => void kept.set(key, bytes),
    get: async (key) => kept.get(key) ?? null,
    list: async (prefix) => [...kept.keys()].filter((k) => k.startsWith(prefix)),
    delete: async (keys) => void keys.forEach((k) => kept.delete(k)),
  };
};

describe("keeping the code of a version", () => {
  it("keeps the worker's modules but not its source maps, which are never run", async () => {
    const files = read(fixture);
    const index = JSON.parse(new TextDecoder().decode(files.get("bundle.json"))) as {
      files: { path: string; size: number; digest: string }[];
    };
    const map = new TextEncoder().encode("x".repeat(2_000_000));
    files.set("worker/index.js.map", map);
    index.files.push({
      path: "worker/index.js.map",
      size: map.length,
      digest: `sha256:${"0".repeat(64)}`,
    });
    files.set("bundle.json", new TextEncoder().encode(JSON.stringify(index)));
    const store = memory();
    const digest = await keepCode(store, files);
    expect(digest).not.toBeNull();
    const modules = await readCode(store, digest ?? "");
    expect(Object.keys(modules.modules).filter((n) => n.endsWith(".map"))).toEqual([]);
    expect(Object.keys(modules.modules)).toContain("index.js");
    // The 2 MB map did not go into what is stored.
    expect([...store.kept.values()].every((b) => b.length < 1_000_000)).toBe(true);
  });
});
