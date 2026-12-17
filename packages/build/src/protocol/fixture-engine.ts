import type { Engine } from "./engine.ts";
import { EngineFailure } from "./engine.ts";

/**
 * A deterministic engine for the recordings of fixtures/worker/ and for tests of the shell:
 * it knows one small app (module `tasks`) instead of running one. An entry named
 * `src/broken.ts` fails to load; an `out_dir` containing `slow` waits until cancelled.
 */
export const fixtureEngine: Engine = {
  async load(request, ctx) {
    ctx.emit({
      kind: "progress",
      phase: "load",
      message: `Running ${request.entry}`,
      done: null,
      total: null,
    });
    if (request.entry === "src/broken.ts") {
      throw new EngineFailure("The app could not be loaded.", [
        {
          code: "SF3003",
          severity: "error",
          message: "Loading the app threw: TypeError: z.object is not a function.",
          location: {
            path: "src/broken.ts",
            line: 3,
            column: 15,
            end_line: null,
            end_column: null,
          },
        },
      ]);
    }
    const input = {
      type: "object",
      properties: { title: { type: "string", minLength: 1 } },
      required: ["title"],
      additionalProperties: false,
    };
    const output = {
      type: "object",
      properties: { id: { type: "integer" } },
      required: ["id"],
      additionalProperties: false,
    };
    return [
      { kind: "action", module: "tasks", name: "create_task", schemas: { input, output } },
      {
        kind: "action",
        module: "tasks",
        name: "complete_task",
        schemas: {
          input: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
        },
      },
      {
        kind: "query",
        module: "tasks",
        name: "list_tasks",
        schemas: { output: { type: "array", items: output } },
      },
      { kind: "table", module: "tasks", name: "tasks", schemas: {} },
    ];
  },
  async bundle(request, ctx) {
    const steps = ["bundle", "manifest", "write"];
    for (const [index, phase] of steps.entries()) {
      ctx.emit({ kind: "progress", phase, message: null, done: index, total: steps.length });
      if (request.out_dir.includes("slow")) {
        await new Promise<void>((resolve) => ctx.cancel.onCancel(resolve));
        return {
          bundle_dir: request.out_dir,
          manifest_path: `${request.out_dir}/manifest.json`,
          digest: `sha256:${"0".repeat(64)}`,
          files: 0,
          bytes: 0,
        };
      }
    }
    return {
      bundle_dir: request.out_dir,
      manifest_path: `${request.out_dir}/manifest.json`,
      digest: "sha256:5f1c3a5e0d9b8c7f6a4e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a",
      files: 6,
      bytes: 48213,
    };
  },
  invalidate() {},
};
