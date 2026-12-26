import { on, trigger } from "@stackforge/sdk";

const DAY = 86_400_000;

/** A change can be undone for a day: older ones only take room. */
export const tidy = trigger(
  {
    name: "tidy",
    description: "Forget the changes that can no longer be undone.",
    on: on.cron("20 3 * * *"),
  },
  async ({ scheduledAt }, { changes }) => {
    await changes.deleteMany({ where: { at: { lt: new Date(scheduledAt.getTime() - DAY) } } });
  },
);
