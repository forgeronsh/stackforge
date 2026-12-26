import { action, z } from "@stackforge/sdk";

import { UPLOADS } from "../domain/entities/document.entity.ts";

export const startUpload = action(
  {
    name: "documents.startUpload",
    description:
      "Start sending a file (PDF, PNG or JPEG, 25 MB at most), to publish it or to add it to someone's papers.",
    access: "hr",
    interfaces: ["web", "api"],
    input: z.object({
      size: z.number().int().positive(),
      contentType: z.enum(["application/pdf", "image/png", "image/jpeg"]),
    }),
    output: z.object({
      fileKey: z.string(),
      url: z.string(),
      size: z.number(),
      partSize: z.number(),
    }),
  },
  async (file, { files, ids }) => {
    const fileKey = `${UPLOADS}${ids.next("fi")}`;
    const { url, size, partSize } = await files.upload(fileKey, file);
    return { fileKey, url, size, partSize };
  },
);
