import { on, trigger } from "@stackforge/sdk";

import type { EntryRow } from "../domain/entities/entry.entity.ts";

/** An email written on a record that did not arrive: its line in the activity says so. */
export const mailReturned = trigger(
  {
    name: "mail-returned",
    description: "Show on the record that an email did not arrive.",
    on: on.mailStatus({ tag: "record", status: ["bounced", "complained", "blocked", "failed"] }),
  },
  async ({ data }, { activity, realtime }) => {
    const [entry] = await activity.list({ where: { mailId: data.id }, limit: 1 });
    if (entry === undefined) return;
    await activity.patch(entry.id, { mailIssue: data.status as EntryRow["mailIssue"] });
    await realtime.publish("crm", "changed");
  },
);
