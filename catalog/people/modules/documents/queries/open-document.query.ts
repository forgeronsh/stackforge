import { query, z } from "@stackforge/sdk";

export const openDocument = query(
  {
    name: "documents.open",
    description: "A short-lived address of the file of a document of the company.",
    access: "read",
    interfaces: ["web", "api"],
    input: z.object({ id: z.string() }),
    output: z.object({ url: z.string() }),
  },
  async ({ id }, { documents, shelf }) => {
    const { fileKey, name } = await documents.get(id);
    return shelf.open(fileKey, name);
  },
);
