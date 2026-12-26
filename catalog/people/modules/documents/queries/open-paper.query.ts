import { query, z } from "@stackforge/sdk";

export const openPaper = query(
  {
    name: "documents.openPaper",
    description: "A short-lived address of a paper, for the person it is about and HR.",
    access: "read",
    interfaces: ["web", "api"],
    input: z.object({ id: z.string() }),
    output: z.object({ url: z.string() }),
  },
  async ({ id }, { papers, shelf }) => {
    const { fileKey, name } = await papers.get(id);
    return shelf.open(fileKey, name);
  },
);
