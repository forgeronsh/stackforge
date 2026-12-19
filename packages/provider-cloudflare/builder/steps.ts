/**
 * The builder's steps, inside its container (a fresh VM per build, no Internet): unpack the
 * source, install its dependencies from the lockfile without running any of their scripts,
 * then build it in the sandbox (`stackforge sandbox`), where the app's own code runs with no
 * network and nothing to read but its folder and its tools. The bundle is what comes out.
 */

import { mkdir } from "node:fs/promises";

/** Runs a program; its output lines as they come, its exit code at the end. */
export type Run = (
  program: string,
  args: string[],
  options: { cwd: string; env?: Record<string, string>; line?: (text: string) => void },
) => Promise<number>;

export interface Layout {
  /** The folder the source is unpacked in (`/work/src`). */
  source: string;
  /** The folder the bundle is written to (`/work/out`). */
  out: string;
  /** The archive of the source (`/work/source.tgz`). */
  archive: string;
  bun: string;
  stackforge: string;
  /**
   * What confines the app's code while it builds: `landlock` (`stackforge sandbox`, Linux 6.7 or
   * later), or `vm` where the kernel has no Landlock (Cloudflare Containers): the container is
   * then the sandbox, a VM used once, with no secret and no Internet but package reads.
   */
  confinement?: "landlock" | "vm";
}

/** One line of what the builder reports: its own steps, then `stackforge build --json`'s. */
export type BuilderEvent =
  | {
      event: "builder";
      step: "unpack" | "install" | "build";
      status: "ok" | "fail";
      detail?: string;
    }
  | Record<string, unknown>;

export const BUNDLE = "app.sfb";

/**
 * The three steps; `report` gets each event. Returns whether the bundle was made (at
 * `<out>/app.sfb`).
 */
export async function build(
  layout: Layout,
  run: Run,
  report: (event: BuilderEvent) => void,
): Promise<boolean> {
  const step = async (
    name: "unpack" | "install" | "build",
    program: string,
    args: string[],
    cwd: string,
    forward = false,
  ) => {
    const lines: string[] = [];
    const code = await run(program, args, {
      cwd,
      env: { STACKFORGE_BUN: layout.bun, NO_COLOR: "1" },
      line: (text) => {
        if (!forward) return void lines.push(text);
        try {
          report(JSON.parse(text) as BuilderEvent);
        } catch {
          lines.push(text);
        }
      },
    });
    report({
      event: "builder",
      step: name,
      status: code === 0 ? "ok" : "fail",
      ...(code === 0 ? {} : { detail: lines.slice(-20).join("\n") }),
    });
    return code === 0;
  };
  // GNU tar keeps every member inside the folder (it drops leading `/` and refuses `..`).
  if (
    !(await step(
      "unpack",
      "tar",
      ["-xzf", layout.archive, "-C", layout.source, "--no-same-owner", "--no-same-permissions"],
      layout.source,
    ))
  )
    return false;
  // The only step that reaches the registry: the lockfile as it is, no install scripts.
  if (
    !(await step(
      "install",
      layout.bun,
      ["install", "--frozen-lockfile", "--ignore-scripts", "--no-progress"],
      layout.source,
    ))
  )
    return false;
  // What the sandbox may write must exist before it starts.
  await mkdir(`${layout.source}/.stackforge`, { recursive: true });
  await mkdir(layout.out, { recursive: true });
  const bunDir = layout.bun.slice(0, layout.bun.lastIndexOf("/"));
  const buildArgs = ["build", "-C", layout.source, "-o", `${layout.out}/${BUNDLE}`, "--json"];
  if (layout.confinement === "vm")
    return step("build", layout.stackforge, buildArgs, layout.source, true);
  return step(
    "build",
    layout.stackforge,
    [
      "sandbox",
      "--read",
      layout.source,
      "--read",
      bunDir,
      "--read",
      layout.stackforge,
      "--write",
      `${layout.source}/.stackforge`,
      "--write",
      layout.out,
      "--",
      layout.stackforge,
      ...buildArgs,
    ],
    layout.source,
    true,
  );
}
