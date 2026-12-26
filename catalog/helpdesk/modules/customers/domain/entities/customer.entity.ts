import { entity, z } from "@stackforge/sdk";

import { CUSTOMER_TYPES } from "../../../desk/index.ts";

const CustomerSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(120),
  /** Decides how fast a reply is due. */
  type: z.enum(CUSTOMER_TYPES),
  /** The person of the Organization who looks after it. */
  managerId: z.string().nullable(),
  /** People who write from it join this customer: `moreau.example`. */
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "A domain is written moreau.example.")
    .nullable(),
});

export type CustomerRow = Readonly<z.output<typeof CustomerSchema>>;

/** Addresses anyone can have: they say nothing about a company. */
const PUBLIC_MAIL = new Set(
  "gmail.com googlemail.com outlook.com hotmail.com hotmail.fr live.com live.fr yahoo.com yahoo.fr icloud.com me.com orange.fr wanadoo.fr free.fr sfr.fr laposte.net proton.me protonmail.com gmx.com".split(
    " ",
  ),
);

export const Customer = entity("Customer", CustomerSchema);

/** The domain of an address, when it is a company's own. */
export function companyDomain(email: string): string | null {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  return PUBLIC_MAIL.has(domain) ? null : domain;
}
