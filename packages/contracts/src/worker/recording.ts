import { z } from "zod";

/*
 * A recording is a JSON Lines file of fixtures/worker/: a header, then the lines exchanged in
 * order. A line to the worker is kept raw, so that a recording can hold a broken line; a line
 * from the worker is kept parsed, and compared field by field.
 */

export const WorkerRecordingHeader = z.strictObject({
  recording: z.literal("worker/1"),
  name: z.string(),
  description: z.string(),
});

export const WorkerRecordingLine = z.union([
  z.strictObject({ to_worker: z.string() }),
  z.strictObject({ from_worker: z.record(z.string(), z.unknown()) }),
]);
export type WorkerRecordingLine = z.infer<typeof WorkerRecordingLine>;
