import { on, trigger } from "@stackforge/sdk";

import type { CycleRow } from "../../planning/index.ts";
import { CycleSnapshot } from "../domain/entities/cycle-snapshot.entity.ts";

/** Every hour, the day's line of each running cycle: the burn-up chart grows from these. */
export const snapshotCycles = trigger(
  {
    name: "snapshot-cycles",
    on: on.cron("15 * * * *", { timezone: "UTC" }),
    description: "Write today's scope, started and done of every running cycle.",
  },
  async ({ step, scheduledAt }, { tracker, progress, snapshots }) => {
    const running: CycleRow[] = await step("running", () => tracker.planning().running());
    const day = scheduledAt.toISOString().slice(0, 10);
    for (const cycle of running) {
      await step(`cycle-${cycle.id}`, async () => {
        const measured = await progress.measure(cycle);
        await snapshots.save(
          CycleSnapshot.create({ id: `${cycle.id}:${day}`, cycleId: cycle.id, day, ...measured }),
        );
      });
    }
  },
);
