import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { build, type BuilderEvent, type Run } from "./steps.ts";

const layout = () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-builder-"));
  return {
    source: join(dir, "src"),
    out: join(dir, "out"),
    archive: join(dir, "source.tgz"),
    bun: "/opt/bun/bin/bun",
    stackforge: "/usr/local/bin/stackforge",
  };
};

describe("the builder's steps", () => {
  it("unpacks, installs without scripts, then builds in the sandbox", async () => {
    const at = layout();
    const calls: string[][] = [];
    const run: Run = async (program, args, options) => {
      calls.push([program, ...args]);
      if (args.includes("build")) options.line?.('{"event":"end","exit":0}');
      return 0;
    };
    const events: BuilderEvent[] = [];
    expect(await build(at, run, (e) => events.push(e))).toBe(true);
    expect(calls[0]?.slice(0, 3)).toEqual(["tar", "-xzf", at.archive]);
    expect(calls[1]).toEqual([
      at.bun,
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
      "--no-progress",
    ]);
    // The app's code runs only under `stackforge sandbox`, reading its source and its tools.
    expect(calls[2]?.slice(0, 2)).toEqual([at.stackforge, "sandbox"]);
    expect(calls[2]).toContain("--");
    expect(calls[2]?.slice(calls[2].indexOf("--") + 1, calls[2].indexOf("--") + 3)).toEqual([
      at.stackforge,
      "build",
    ]);
    expect(calls[2]).not.toContain("/");
    expect(events).toEqual([
      { event: "builder", step: "unpack", status: "ok" },
      { event: "builder", step: "install", status: "ok" },
      { event: "end", exit: 0 },
      { event: "builder", step: "build", status: "ok" },
    ]);
  });

  it("stops at the first step that fails, with its last lines", async () => {
    const calls: string[] = [];
    const run: Run = async (program, _args, options) => {
      calls.push(program);
      if (program !== "tar") {
        options.line?.("error: lockfile had changes, but lockfile is frozen");
        return 1;
      }
      return 0;
    };
    const events: BuilderEvent[] = [];
    expect(await build(layout(), run, (e) => events.push(e))).toBe(false);
    expect(calls).toEqual(["tar", "/opt/bun/bin/bun"]);
    expect(events.at(-1)).toEqual({
      event: "builder",
      step: "install",
      status: "fail",
      detail: "error: lockfile had changes, but lockfile is frozen",
    });
  });

  it("builds without `stackforge sandbox` where the VM is the sandbox", async () => {
    const at = { ...layout(), confinement: "vm" as const };
    const calls: string[][] = [];
    const run: Run = async (program, args, options) => {
      calls.push([program, ...args]);
      if (args.includes("build")) options.line?.('{"event":"end","exit":0}');
      return 0;
    };
    expect(await build(at, run, () => undefined)).toBe(true);
    expect(calls[2]?.slice(0, 2)).toEqual([at.stackforge, "build"]);
    expect(calls[2]).not.toContain("sandbox");
  });
});
