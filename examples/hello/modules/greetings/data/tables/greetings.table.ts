import { table } from "@stackforge/sdk";

import { Greeting } from "../../domain/entities/greeting.entity.ts";

export const greetings = table("greetings", {
  description: "Every greeting said, newest last.",
  row: Greeting,
  indexes: [["saidAt"]],
});
