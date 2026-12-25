import type { z } from "zod";

import { brand, splitOptions, type Branded } from "./definition.ts";
import type { Duration } from "./workflow.ts";

/*
 * Heavy work done apart from the app: minutes of processor, gigabytes of memory, the libraries of
 * another language. It runs in a box of its own that starts with the files it is given, reaches
 * neither the Internet nor the app, and is gone at the end. A workflow asks for it
 * (`step.compute`), as it is long and must happen, whatever stops in between.
 */

export interface ComputeOptions<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType | undefined = z.ZodType | undefined,
  F extends string = string,
> {
  /** `<module>.<verb>`, as for an action: `sales.forecast`. */
  name: string;
  description?: string;
  /**
   * What the script finds in its box. `python`: Python 3 with numpy, pandas, scipy and openpyxl;
   * no other package can be added.
   */
  tools: "python";
  /** The script, in the folder `compute/` of the project: `compute/forecast.py`. */
  script: `compute/${string}`;
  /** `small` (half a processor, 4 GiB of memory; the default), `medium` (2, 8 GiB), `large` (4, 12 GiB). */
  size?: "small" | "medium" | "large";
  /** It is stopped after that long; 10 minutes by default, 6 hours at most. */
  timeout?: Duration;
  /** What the script reads in `input.json`. */
  input: I;
  /** What it writes in `output.json`, 1 MiB at most; without it, `output` is null. */
  output?: O;
  /**
   * The files of the app put beside the script, by the name they have there:
   * `({ month }) => ({ "sales.csv": `sales/${month}.csv` })`.
   */
  files?: (input: z.output<I>) => Record<string, string>;
  /** The files the script leaves. It fails without one of them. */
  outputs?: readonly F[];
}

export type ComputeDefinition<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType | undefined = z.ZodType | undefined,
  F extends string = string,
> = Branded & {
  readonly name: string;
  readonly options: Readonly<ComputeOptions<I, O, F>>;
};

/** What a compute gives to the workflow. */
export interface Computed<O extends z.ZodType | undefined, F extends string> {
  output: O extends z.ZodType ? z.output<O> : null;
  /** The files kept (`save`), by their name in the box. */
  files: Partial<Record<F, { key: string; size: number }>>;
}

/**
 * Heavy work in a box of its own, in `computes/`: a script of the app with the files it needs.
 * `await step.compute("forecast", forecast, { month }, { save: { "next.csv": "forecast.csv" } })`
 * runs it from a workflow. Needs `compute.run` in app.ts.
 */
export function compute<
  I extends z.ZodType,
  O extends z.ZodType | undefined = undefined,
  const F extends string = never,
>(options: ComputeOptions<I, O, F>): ComputeDefinition<I, O, F> {
  const { literal } = splitOptions({ ...options }, ["input", "output", "files"]);
  return brand(Object.freeze({ name: options.name, options: Object.freeze({ ...options }) }), {
    kind: "compute",
    name: options.name,
    options: literal,
    // Only the app reads them: the manifest says nothing of its shape.
    schemas: {},
  });
}
