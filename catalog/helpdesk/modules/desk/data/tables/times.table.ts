import { table } from "@stackforge/sdk";

import { ServiceTimes } from "../../domain/entities/service-times.entity.ts";

export const times = table("times", {
  description: "One row: how fast each type of customer is answered, and the opening hours.",
  row: ServiceTimes,
});
