import { job } from "@stackforge/sdk";

import { dayOf } from "../../../shared/days.ts";
import type { ChangeRow } from "../domain/entities/change.entity.ts";
import type { PersonRow } from "../domain/entities/person.entity.ts";

/** Each night: the changes planned for the day, and those whose last day was yesterday. */
export const startDay = job(
  {
    name: "start-day",
    cron: "5 0 * * *",
    timezone: "Europe/Paris",
    description: "Apply the changes planned for today, and take out of the directory who left.",
  },
  async ({ step, scheduledAt }, { changes, people, org }) => {
    const today = dayOf(scheduledAt);
    const due: ChangeRow[] = await step("due", () =>
      changes.list({ where: { state: "planned", on: { lte: today } }, orderBy: { on: "asc" } }),
    );
    for (const change of due) await step(`change-${change.id}`, () => org.apply(change));
    const left: PersonRow[] = await step("left", () =>
      people.list({ where: { gone: false, leaveOn: { lt: today } } }),
    );
    for (const { id } of left)
      await step(`left-${id}`, async () => {
        await people.patch(id, { gone: true });
      });
  },
);
