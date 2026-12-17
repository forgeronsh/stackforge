import { policy } from "@stackforge/sdk";
import type { Deal } from "../domain/entities/deal.entity";

export const dealPolicy = policy("deal", {
  move: ({ person }, deal: Deal) => deal.ownerId === person.id || person.has("approve"),
  delete: ({ person }) => person.has("delete"),
});
