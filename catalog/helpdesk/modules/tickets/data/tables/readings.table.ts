import { table } from "@stackforge/sdk";

import { Reading } from "../../domain/entities/reading.entity.ts";

export const readings = table("readings", {
  description: "When each person last looked at a ticket.",
  row: Reading,
  people: { personId: "about" },
  indexes: [["personId"]],
});
