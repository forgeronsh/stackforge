import { query, z } from "@stackforge/sdk";

import type { DirectoryApi } from "../../directory/index.ts";
import { Paper } from "../domain/entities/paper.entity.ts";

export const listPapers = query(
  {
    name: "documents.papers",
    description: "One's own papers, or those of someone for HR. Never offered to an assistant.",
    access: "read",
    interfaces: ["web", "api"],
    input: z.object({ personId: z.string().optional() }),
    output: z.array(Paper.omit({ fileKey: true })),
  },
  async (input, { papers, modules }) => {
    const personId = input.personId ?? (await (modules.directory as DirectoryApi).me())?.id;
    if (personId === undefined) return [];
    return papers.list({ where: { personId }, orderBy: { on: "desc", id: "desc" }, limit: 500 });
  },
);
