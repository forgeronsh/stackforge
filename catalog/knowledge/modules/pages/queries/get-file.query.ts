import { domainError, query, z } from "@stackforge/sdk";

export const getFile = query(
  {
    name: "pages.file",
    description: "A short-lived address to see or download a file of a page.",
    access: "read",
    input: z.object({ key: z.string().max(400), save: z.boolean().default(false) }),
    output: z.object({ url: z.string() }),
  },
  async ({ key, save }, { pages, files }) => {
    const [root, page, id, name, ...rest] = key.split("/");
    if (root !== "pages" || !page || !id || !name || rest.length > 0)
      throw domainError("NOT_FOUND", "No such file.");
    await pages.get(page);
    const { url } = await files.url(key, save ? { filename: name } : {});
    return { url };
  },
);
