import { query, z } from "@stackforge/sdk";

import { MAILBOX } from "../../../shared/mail-thread.ts";
import type { InboxRow } from "../domain/entities/inbox.entity.ts";

export const inboxAddress = query(
  {
    name: "desk.inboxAddress",
    description:
      "The address to forward the mails of an inbox to: each one written to it becomes a ticket there. Null where this server receives no mail.",
    access: "admin",
    input: z.object({ id: z.string() }),
    output: z.object({ address: z.string().nullable() }),
    cliArgs: ["id"],
  },
  async ({ id }, { inboxes, email }) => {
    const inbox: InboxRow = await inboxes.get(id);
    return {
      address: await email.address({ to: MAILBOX, thread: inbox.id }).catch(() => null),
    };
  },
);
