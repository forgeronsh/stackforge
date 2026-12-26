import { entity, z } from "@stackforge/sdk";

import { COMPANY_SIZES, COMPANY_TYPES } from "../../../../shared/domain/choices.ts";

const line = z.string().trim().max(200);

export const CompanyFields = z.object({
  id: z.string(),
  name: line.min(1),
  /** Without `https://` nor `www.`; no two companies share one. */
  website: line.nullable(),
  /** What it does, in a few words. */
  what: line,
  city: line,
  type: z.enum(COMPANY_TYPES),
  size: z.enum(COMPANY_SIZES).nullable(),
  ownerId: z.string().nullable(),
  /** The last email, call or meeting. */
  lastAt: z.date().nullable(),
});
export type CompanyRow = z.output<typeof CompanyFields>;

export const Company = entity("Company", CompanyFields);

/** `https://www.Transalp.eu/fr/` is `transalp.eu/fr`; null when nothing is left. */
export function websiteOf(text: string | null | undefined): string | null {
  const site = (text ?? "")
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "");
  return site === "" ? null : site;
}
