import { action, z } from "@stackforge/sdk";

import type { PersonRow } from "../../directory/index.ts";
import { documentToRead } from "../messages/document-to-read.message.ts";

export const remindReaders = action(
  {
    name: "documents.remind",
    description: "Tell everyone who did not read a document yet that it waits for them.",
    access: "hr",
    input: z.object({ id: z.string() }),
    output: z.object({ told: z.number() }),
  },
  async ({ id }, { documents, audience, notify }) => {
    const document = await documents.get(id);
    const missing: PersonRow[] = await audience.missing(document);
    for (const { memberId } of missing)
      await notify(memberId!, documentToRead, { name: document.name, id });
    return { told: missing.length };
  },
);
