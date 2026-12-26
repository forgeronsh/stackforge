import { entity, z } from "@stackforge/sdk";

const line = z.string().trim().max(200);

export const ContactFields = z.object({
  id: z.string(),
  name: line.min(1),
  /** The job title. */
  role: line,
  companyId: z.string(),
  /** In lowercase; no two people share one. */
  email: z.email().max(254).nullable(),
  phone: line,
  /** Whether this person makes the decision. */
  decides: z.boolean(),
  lastAt: z.date().nullable(),
});
export type ContactRow = z.output<typeof ContactFields>;

/** Someone outside: a customer, not a member of the Organization. */
export const Contact = entity("Contact", ContactFields);

export const emailOf = (text: string | null | undefined): string | null =>
  (text ?? "").trim().toLowerCase() || null;
