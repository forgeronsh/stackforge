import { entity, z, domainError } from "@stackforge/sdk";
import { Amount, DealStage } from "../value-objects/amount.vo";
import { CompanyId, PersonId } from "@shared/ids.vo";

export const Deal = entity(
  "Deal",
  z.object({
    id: z.string(),
    companyId: CompanyId,
    ownerId: PersonId,
    title: z.string().trim().min(3).max(120),
    amount: Amount,
    stage: DealStage,
    closedAt: z.date().nullable(),
  }),
  {
    move(deal, to: DealStage, now: Date) {
      if (DealStage.isClosed(deal.stage))
        throw domainError("CONFLICT", "A closed deal cannot move.");
      return { ...deal, stage: to, closedAt: DealStage.isClosed(to) ? now : null };
    },
  },
);
