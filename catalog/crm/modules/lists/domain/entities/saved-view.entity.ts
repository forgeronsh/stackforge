// A way to look at the deals, the companies or the people, kept under a name.
import { entity, z } from "@stackforge/sdk";

import { Filters } from "../../../../shared/domain/filters.ts";

const ViewFields = z.object({
  id: z.string(),
  page: z.enum(["deals", "companies", "people"]),
  name: z.string().trim().min(1).max(60),
  filters: Filters,
  layout: z.enum(["board", "table"]),
  ownerId: z.string(),
  /** Seen by everyone in the CRM, or by its owner only. */
  shared: z.boolean(),
});
export type ViewRow = z.output<typeof ViewFields>;

export const SavedView = entity("SavedView", ViewFields);
