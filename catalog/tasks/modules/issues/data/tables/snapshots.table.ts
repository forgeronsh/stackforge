import { table } from "@stackforge/sdk";

import { CycleSnapshot } from "../../domain/entities/cycle-snapshot.entity.ts";

export const snapshots = table("snapshots", {
  description: "Each cycle day by day: scope, started, done.",
  row: CycleSnapshot,
  indexes: [["cycleId"]],
});
