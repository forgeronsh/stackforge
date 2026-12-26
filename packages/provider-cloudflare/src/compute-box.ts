/** What the box of a compute (`crates/sf-compute/python/cloud.py`) says, and how it is read. */

/** What a script became, as its box says: the script could have changed what the box says. */
export type BoxEnd =
  | { state: "done"; files: Record<string, number> }
  | { state: "failed"; reason: "script" | "memory" | "timeout"; error: string; log: string }
  /** The machine failed it, not the script. */
  | { state: "broken"; error: string };

/** Beyond, a log is cut: the box keeps less. */
const LOG = 16_384;

const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.slice(-max) : "";
const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** What a box answered, of which nothing is taken for granted. */
export function readEnd(value: unknown): BoxEnd | null {
  const said = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  if (said.state === "running") return null;
  if (said.state === "done" && typeof said.files === "object" && said.files !== null)
    return {
      state: "done",
      files: Object.fromEntries(
        Object.entries(said.files).map(([name, size]) => [name, count(size)]),
      ),
    };
  if (said.state === "failed")
    return {
      state: "failed",
      reason: said.reason === "memory" || said.reason === "timeout" ? said.reason : "script",
      error: text(said.error, 2000),
      log: text(said.log, LOG),
    };
  return { state: "broken", error: "The box gave no answer that can be read." };
}
