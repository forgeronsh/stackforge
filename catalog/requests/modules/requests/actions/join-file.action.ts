import { action, z } from "@stackforge/sdk";

import { uploadsOf } from "../services/writer.service.ts";

const TYPES = /^(image|text|application)\/[\w.+-]+$/;

export const joinFile = action(
  {
    name: "requests.joinFile",
    description:
      "Open the upload of a file to join to a request: the page sends it, then names its `key` in requests.send.",
    access: "write",
    interfaces: ["web", "api"],
    input: z.object({
      name: z.string().trim().min(1).max(200),
      size: z.int().min(1),
      type: z.string().max(100).default(""),
    }),
    output: z.object({ key: z.string(), upload: z.any() }),
    rateLimit: { per: "person", max: 60, window: "1h" },
  },
  async ({ size, type }, { files, ids, person }) => {
    const key = `${uploadsOf(person.id)}${ids.next("fl")}`;
    const contentType = TYPES.test(type) ? type : "application/octet-stream";
    return { key, upload: await files.upload(key, { size, contentType }) };
  },
);
