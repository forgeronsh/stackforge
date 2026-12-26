// A workflow that rests while the app is updated: which changes of its code it can go on with.
import { type LeasedRun, WorkStore, follows, stepsAtRest } from "@stackforge/host-core";
import { memorySqlite } from "@stackforge/testing";
import { describe, expect, it } from "vitest";

import { app, workflow, z, type Step } from "./index.ts";
import { Engine } from "./runtime/engine.ts";

type Path = (step: Step) => Promise<unknown>;
const job = { person: { kind: "job" as const, id: "buy", levels: [] }, requestId: "r" };
const HOUR = 3_600_000;

/** Runs `before` until it rests, then until its rest is over, and asks `after` whether it follows. */
async function update(before: Path, after: Path) {
  const runs = new WorkStore(memorySqlite());
  const calls: string[] = [];
  const version = (body: Path) =>
    new Engine({
      sources: [
        app({
          id: "moreau.shop",
          name: "Shop",
          permissions: { "jobs.background": {} },
        } as never),
        workflow({ name: "buy", input: z.object({}) }, (_, { step }) => body(step)),
      ],
      transport: {
        call: ({ op, args }) => {
          calls.push(op);
          runs.apply((args as { work: never }).work, 0);
          return Promise.resolve({ ok: true, result: { results: [] } } as never);
        },
      },
      sinks: new Proxy({}, { get: () => () => {} }) as never,
      now: () => new Date(0),
      newId: (prefix) => prefix,
      queued: "host",
    });
  runs.start([{ id: "wf_1", kind: "workflow", name: "buy", input: {} }], 0);
  const [first] = runs.lease(0);
  await version(before).advance(first as LeasedRun, job);
  runs.ranBy(first!.run, "sha256:one");
  const [leased] = runs.lease(2 * HOUR) as [LeasedRun];
  expect(leased.code).toBe("sha256:one");
  const done = calls.length;
  const { run } = leased;
  const reply = await version(after)
    .replay({ run, steps: stepsAtRest(leased) })
    .then(
      (replayed) => ({ state: "replayed" as const, ...replayed }),
      (error: unknown) => ({ state: "failed" as const, error: String(error) }),
    );
  // It only looked.
  expect(calls).toHaveLength(done);
  return follows(leased, reply);
}

const never = () => {
  throw new Error("A step ran in a replay.");
};
const bought: Path = async (step) => {
  await step.run("reserve", () => 1);
  await step.sleep("delivery", "1h");
  await step.run("ask", () => 2);
};

describe("a workflow at rest goes on with the new code", () => {
  it.each<[string, Path]>([
    ["the code did not change", bought],
    [
      "a step after the wait is new",
      async (step) => {
        await step.run("reserve", never);
        await step.sleep("delivery", "1h");
        await step.run("invoice", never);
        await step.run("ask", never);
      },
    ],
    [
      "a step does something else, or the wait another time",
      async (step) => {
        await step.run("reserve", () => never());
        await step.sleep("delivery", "3d");
      },
    ],
  ])("when %s", async (_, after) => {
    expect(await update(bought, after)).toBe(true);
  });
});

describe("a workflow at rest stays with the code that had it", () => {
  it.each<[string, Path]>([
    [
      "a finished step has another name",
      async (step) => {
        await step.run("book", never);
        await step.sleep("delivery", "1h");
      },
    ],
    [
      "a finished step is gone",
      async (step) => {
        await step.sleep("delivery", "1h");
      },
    ],
    [
      "the wait has another name",
      async (step) => {
        await step.run("reserve", never);
        await step.sleep("parcel", "1h");
      },
    ],
    [
      "a step comes before the wait",
      async (step) => {
        await step.run("reserve", never);
        await step.run("check", never);
        await step.sleep("delivery", "1h");
      },
    ],
    [
      "the wait is of another kind",
      async (step) => {
        await step.run("reserve", never);
        await step.approval("delivery", { to: { person: "ada" }, title: "Arrived" });
      },
    ],
    [
      "something else is waited for beside",
      async (step) => {
        await step.run("reserve", never);
        await Promise.race([step.sleep("delivery", "1h"), step.sleep("reminder", "2h")]);
      },
    ],
    ["it ends before the wait", (step) => step.run("reserve", never)],
    [
      "the code fails",
      async () => {
        throw new Error("no");
      },
    ],
  ])("when %s", async (_, after) => {
    expect(await update(bought, after)).toBe(false);
  });
});
