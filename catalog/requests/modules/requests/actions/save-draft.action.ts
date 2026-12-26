import { action, z } from "@stackforge/sdk";

import { Values } from "../../../shared/flow/form.ts";
import { FileRef } from "../domain/entities/request.entity.ts";

export const saveDraft = action(
  {
    name: "requests.saveDraft",
    description:
      "Keep a request without sending it. `type` is the id of a type of types.list; `values` holds the answers by question id (`from` and `to` for a period, dates as YYYY-MM-DD, amounts as numbers in text). The person reads it and sends it.",
    access: "write",
    input: z.object({
      id: z.string().optional(),
      type: z.string(),
      values: Values,
      files: z.array(FileRef).max(20).default([]),
    }),
    output: z.object({ id: z.string() }),
  },
  async (input, { realtime, requests, writer }) => {
    const { next } = await writer.write(input);
    await requests.save(next);
    await realtime.publish("requests", "moved", {});
    return { id: next.id };
  },
);
