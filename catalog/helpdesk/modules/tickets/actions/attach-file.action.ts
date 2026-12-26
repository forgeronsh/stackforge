import { action, z } from "@stackforge/sdk";

export const attachFile = action(
  {
    name: "tickets.attach",
    description:
      "Open the upload of a file for a message, 10 MB at most. Give its key and name to tickets.reply, note or sideChat once it is sent.",
    access: "write",
    input: z.object({
      name: z.string().trim().min(1).max(200),
      size: z
        .int()
        .min(1)
        .max(10 * 1024 * 1024),
      type: z.string().max(200).default("application/octet-stream"),
    }),
    output: z.object({ key: z.string(), name: z.string(), upload: z.any() }),
  },
  async ({ name, size, type }, { files, ids }) => {
    const plain = name.replace(/[^\w.-]+/g, "_").slice(-100);
    const key = `files/${ids.next("fl")}/${plain}`;
    const upload = await files.upload(key, {
      size,
      contentType: type || "application/octet-stream",
      overwrite: false,
    });
    return { key, name, upload };
  },
);
