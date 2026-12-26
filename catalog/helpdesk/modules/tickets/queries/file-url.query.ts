import { domainError, query, z } from "@stackforge/sdk";

import type { MessageRow } from "../domain/entities/message.entity.ts";

export const fileUrl = query(
  {
    name: "tickets.file",
    description: "A short-lived address to download a file of a message.",
    access: "read",
    input: z.object({ messageId: z.string(), key: z.string() }),
    output: z.object({ url: z.string() }),
  },
  async ({ messageId, key }, { messages, files }) => {
    const message: MessageRow = await messages.get(messageId);
    const file = message.files.find((f) => f.key === key);
    if (file === undefined) throw domainError("NOT_FOUND", "This file is not in the message.");
    const { url } = await files.url(key, { filename: file.name });
    return { url };
  },
);
