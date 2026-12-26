/**
 * Takes the computes of an app through their boxes (`computes.ts`): fills one, looks at it until
 * its script is over, keeps what it left. It belongs to an App Host, which may stop at any time: a
 * compute handed over again finds its box where it was.
 */
import { Failure, typeOfName, type LeasedCompute, type Quotas } from "@stackforge/host-core";
import { limits, type ComputeAnswer } from "@stackforge/contracts/host-api";
import type { Compute } from "@stackforge/contracts/manifest";

import type { BoxEnd } from "./compute-box.ts";
import type { ComputeObject } from "./computes.ts";
import { euStub } from "./jurisdiction.ts";

/** The computes of one app side by side: one at a time, what is left of its quota is known. */
export const PARALLEL_COMPUTES = 1;

/** The most a script gives as its output: beyond, it leaves a file. */
const OUTPUT_BYTES = limits.step_value_bytes;
/** How long between two looks: short at first, for a script of a few seconds. */
const LOOKS_MS = [500, 1000, 2000, 5000];

export interface ComputeBindings {
  /** The boxes of `compute()` by size, a Worker of their own; absent, no app that asks for them installs. */
  SF_COMPUTE_SMALL?: DurableObjectNamespace<ComputeObject>;
  SF_COMPUTE_MEDIUM?: DurableObjectNamespace<ComputeObject>;
  SF_COMPUTE_LARGE?: DurableObjectNamespace<ComputeObject>;
}

/** The box named `id`, in the European Union like the data it works on. */
export function computeBox(env: ComputeBindings, size: Compute["size"], id: string): Box {
  const boxes = {
    small: env.SF_COMPUTE_SMALL,
    medium: env.SF_COMPUTE_MEDIUM,
    large: env.SF_COMPUTE_LARGE,
  }[size];
  if (boxes === undefined) throw new Error("This platform has no box for compute().");
  return euStub(boxes, id) as unknown as Box;
}

export type Box = Pick<ComputeObject, "open" | "put" | "go" | "look" | "file" | "close">;

export interface DriverDeps {
  declared: Record<string, Compute>;
  /** The box of a compute, its own whichever host asks. */
  box(size: Compute["size"], id: string): Box;
  /** The script of the live version, by its path in the bundle. */
  script(path: string): Promise<Uint8Array<ArrayBuffer> | null>;
  read(key: string): Promise<{ size: number; body: ReadableStream<Uint8Array> } | null>;
  /** Refuses (`Failure`) files the app may not keep: their size, their type, its quota. */
  check(files: { name: string; size: number }[]): Promise<void>;
  save(key: string, body: ReadableStream<Uint8Array>, size: number, type: string): Promise<void>;
  /** Whether its run still waits for it. */
  wanted(one: LeasedCompute): Promise<boolean>;
  quotas: Pick<Quotas, "computeSeconds" | "spendCompute">;
}

/** How a try ended: an answer for the run, a machine that failed, or nobody waiting any more. */
export type Tried = { answer: ComputeAnswer } | { broken: string } | { unwanted: true };

const failed = (error: string, log = ""): Tried => ({ answer: { status: "failed", error, log } });

const MEMORY = { small: 4, medium: 8, large: 12 };

const why = (end: BoxEnd & { state: "failed" }, size: Compute["size"], seconds: number) =>
  end.reason === "timeout"
    ? `it took more than its ${seconds} seconds`
    : end.reason === "memory"
      ? `it was killed: a ${MEMORY[size]} GB job most often takes too much memory`
      : end.error;

export async function driveCompute(
  id: string,
  one: LeasedCompute,
  deps: DriverDeps,
): Promise<Tried> {
  const declared = Object.hasOwn(deps.declared, one.name) ? deps.declared[one.name] : undefined;
  if (declared === undefined) return failed("this version of the app no longer has this compute");
  const box = deps.box(declared.size, id);
  let tried: Tried;
  try {
    tried = await through(box, one, declared, deps);
  } catch (error) {
    tried =
      error instanceof Failure
        ? failed(error.error.message)
        : { broken: error instanceof Error ? error.message : String(error) };
  }
  // Paid from the first second to the last, whatever became of it.
  deps.quotas.spendCompute(await box.close());
  return tried;
}

async function through(
  box: Box,
  one: LeasedCompute,
  declared: Compute,
  deps: DriverDeps,
): Promise<Tried> {
  const seconds = deps.quotas.computeSeconds(declared.timeoutSeconds);
  if ((await box.open()) === "new") {
    const missing = await fill(box, one, declared, deps);
    if (missing !== null) return failed(missing);
    await box.go(seconds);
  }
  for (let i = 0; ; i++) {
    const end = await box.look();
    if (end.state === "broken") return { broken: end.error };
    if (end.state === "failed") return failed(why(end, declared.size, seconds), end.log);
    if (end.state === "done") return take(box, one, declared, end.files, deps);
    if (!(await deps.wanted(one))) return { unwanted: true };
    await scheduler.wait(LOOKS_MS[Math.min(i, LOOKS_MS.length - 1)]!);
  }
}

/** Gives the box all the script starts with; in words, what is missing. */
async function fill(
  box: Box,
  one: LeasedCompute,
  declared: Compute,
  deps: DriverDeps,
): Promise<string | null> {
  const script = await deps.script(declared.script);
  if (script === null) throw new Error(`The version has no ${declared.script}.`);
  await box.put({ script: true }, script, script.length);
  for (const [name, key] of Object.entries(one.files)) {
    const file = await deps.read(key);
    if (file === null) return `The file \`${key}\` does not exist.`;
    await box.put({ file: name }, file.body, file.size);
  }
  const input = new TextEncoder().encode(JSON.stringify(one.input));
  await box.put({ file: "input.json" }, input, input.length);
  return null;
}

/** Keeps the files the script left, once all of them may be kept. */
async function take(
  box: Box,
  one: LeasedCompute,
  declared: Compute,
  left: Record<string, number>,
  deps: DriverDeps,
): Promise<Tried> {
  const sizes = new Map(Object.entries(left));
  let output: unknown = null;
  const size = sizes.get("output.json");
  if (size !== undefined) {
    if (size > OUTPUT_BYTES)
      return failed(
        `\`output.json\` holds at most ${OUTPUT_BYTES} bytes: leave the rest in a file of \`outputs\``,
      );
    const body = await box.file("output.json");
    if (body === null) return failed("`output.json` cannot be read");
    // No more than it said: what runs in the box may say anything.
    const bytes = await new Response(body.pipeThrough(new FixedLengthStream(size))).text();
    try {
      output = JSON.parse(bytes);
    } catch (error) {
      return failed(`\`output.json\` is not JSON: ${String(error)}`);
    }
  }
  const files: { name: string; key: string; size: number }[] = [];
  for (const name of declared.outputs) {
    const bytes = sizes.get(name);
    if (bytes === undefined) return failed(`it did not write \`${name}\``);
    const key = Object.hasOwn(one.save, name) ? one.save[name] : undefined;
    if (key !== undefined) files.push({ name, key, size: bytes });
  }
  await deps.check(files);
  if (!(await deps.wanted(one))) return { unwanted: true };
  for (const file of files) {
    const body = await box.file(file.name);
    if (body === null) throw new Error(`The box no longer has \`${file.name}\`.`);
    await deps.save(file.key, body, file.size, typeOfName(file.name));
  }
  return {
    answer: {
      status: "done",
      output: output as null,
      files: Object.fromEntries(files.map((file) => [file.name, file.size])),
    },
  };
}
