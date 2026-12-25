import { table } from "@stackforge/sdk";

import { RequestType } from "../../domain/entities/request-type.entity.ts";

export const request_types = table("request_types", {
  description: "The types an admin changed or added; the others are the defaults of the app.",
  row: RequestType,
});
