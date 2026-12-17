import { entity, z } from "@stackforge/sdk";
import { CompanyId } from "@shared/ids.vo";

export const Company = entity(
  "Company",
  z.object({ id: CompanyId, name: z.string().min(1), siren: z.string().length(9) }),
  {},
);
