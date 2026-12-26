/**
 * A real compute, small, for the smoke test after a deploy of the boxes: what a test's box only
 * imitates. It takes the way of an app's (`driveCompute`), with its files in memory.
 */
import { computeBox, driveCompute, type ComputeBindings } from "./compute-driver.ts";
import { SMOKE_FILE, SMOKE_SCRIPT, SMOKE_TOTAL } from "./compute-smoke-script.ts";

type Size = "small" | "medium" | "large";

/** Runs it in a box of that size; says what went wrong, or `null`, and what it cost in seconds. */
export async function tryCompute(
  env: ComputeBindings,
  size: Size,
): Promise<{ message: string | null; seconds: number }> {
  const encoded = new TextEncoder();
  const id = `smoke\n${crypto.randomUUID()}`;
  const saved: number[] = [];
  let seconds = 0;
  const tried = await driveCompute(
    id,
    {
      run: id,
      step: "smoke",
      attempt: 1,
      name: "smoke",
      input: {},
      files: { "in.csv": "in.csv" },
      save: { "out.xlsx": "out.xlsx" },
    },
    {
      declared: {
        smoke: {
          tools: "python",
          script: "worker/compute/smoke.py",
          size,
          timeoutSeconds: 120,
          outputs: ["out.xlsx"],
        },
      },
      box: (asked, name) => computeBox(env, asked, name),
      script: async () => encoded.encode(SMOKE_SCRIPT),
      read: async () => {
        const body = encoded.encode(SMOKE_FILE);
        return { size: body.length, body: new Blob([body]).stream() };
      },
      check: async () => {},
      save: async (_key, body) => {
        saved.push((await new Response(body).arrayBuffer()).byteLength);
      },
      wanted: async () => true,
      quotas: {
        computeSeconds: (asked) => asked,
        spendCompute: (spent) => {
          seconds = spent;
        },
      },
    },
  );
  const message =
    "broken" in tried
      ? tried.broken
      : !("answer" in tried)
        ? "Nobody waited for it."
        : tried.answer.status === "failed"
          ? tried.answer.error
          : JSON.stringify(tried.answer.output) !== JSON.stringify({ total: SMOKE_TOTAL })
            ? `It answered ${JSON.stringify(tried.answer.output)}.`
            : (saved[0] ?? 0) === 0
              ? "It left no workbook."
              : null;
  return { message, seconds };
}
