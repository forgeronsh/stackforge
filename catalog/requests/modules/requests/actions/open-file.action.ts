import { action, domainError, z } from "@stackforge/sdk";

export const openFile = action(
  {
    name: "requests.openFile",
    description:
      "A short-lived address to download a file joined to a request, for who may see the request.",
    access: "read",
    input: z.object({ id: z.string(), key: z.string() }),
    output: z.object({ url: z.string() }),
  },
  async ({ id, key }, { desk, files }) => {
    const row = await desk.readable(id);
    const file = row.files.find((f: { key: string }) => f.key === key);
    if (!file) throw domainError("NOT_FOUND", "This file is not on the request.");
    const { url } = await files.url(key, { filename: file.name, expiresSeconds: 300 });
    return { url };
  },
);
