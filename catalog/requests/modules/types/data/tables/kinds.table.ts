import { table } from "@stackforge/sdk";

import { RequestType } from "../../domain/entities/request-type.entity.ts";

export const kinds = table("kinds", {
  description: "The types an admin changed or added; the others are the defaults of the app.",
  row: RequestType,
  people: { ownerId: "mention" },
});
