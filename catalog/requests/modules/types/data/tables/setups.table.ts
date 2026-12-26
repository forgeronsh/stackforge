import { table } from "@stackforge/sdk";

import { Setup } from "../../domain/entities/setup.entity.ts";

export const setups = table("setups", {
  description: "Who holds each role, the managers and the time to answer: one row, `main`.",
  row: Setup,
  people: { roles: "mention", managers: "mention" },
});
