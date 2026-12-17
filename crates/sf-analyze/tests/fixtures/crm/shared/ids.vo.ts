import { vo, z } from "@stackforge/sdk";

export const CompanyId = vo("CompanyId", z.string().brand<"CompanyId">());
export const PersonId = vo("PersonId", z.string().brand<"PersonId">());
