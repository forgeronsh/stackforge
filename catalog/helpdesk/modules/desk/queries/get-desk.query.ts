import { query, z } from "@stackforge/sdk";

import { Inbox } from "../domain/entities/inbox.entity.ts";
import { Label } from "../domain/entities/label.entity.ts";
import { FIRST_TIMES, ServiceTimes } from "../domain/entities/service-times.entity.ts";

export const getDesk = query(
  {
    name: "desk.get",
    description:
      "The inboxes, the labels, the reply time of each type of customer (key, standard, small) and the opening hours. The ids of inboxes and labels are what the other tools take.",
    access: "read",
    input: z.object({}),
    output: z.object({
      inboxes: z.array(Inbox),
      labels: z.array(Label),
      times: ServiceTimes,
      /** Whether this person may change the settings. */
      admin: z.boolean(),
      /** The person who asks: their own tickets and name are marked. */
      me: z.string(),
    }),
  },
  async (_input, { inboxes, labels, times, person }) => ({
    inboxes: await inboxes.list({ orderBy: { position: "asc", id: "asc" } }),
    labels: await labels.list({ orderBy: { name: "a-z" } }),
    times: (await times.find("desk")) ?? FIRST_TIMES,
    admin: person.has("admin"),
    me: person.id,
  }),
);
