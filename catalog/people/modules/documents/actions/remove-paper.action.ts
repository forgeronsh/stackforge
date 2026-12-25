import { action, z } from "@stackforge/sdk";

import type { PaperRow } from "../domain/entities/paper.entity.ts";

export const removePaper = action(
  {
    name: "documents.removePaper",
    description: "Delete a paper of someone, and its file, for good.",
    access: "hr",
    interfaces: ["web", "api"],
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string() }),
  },
  async ({ id }, { papers, files }) => {
    const { fileKey }: PaperRow = await papers.get(id);
    await papers.delete(id);
    await files.delete(fileKey);
    return { id };
  },
);
