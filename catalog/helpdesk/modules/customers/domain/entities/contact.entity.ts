import { entity, z } from "@stackforge/sdk";

const ContactSchema = z.object({
  id: z.string(),
  customerId: z.string().nullable(),
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254).toLowerCase(),
});

export type ContactRow = Readonly<z.output<typeof ContactSchema>>;

/** `julien.arnaud@x.example` as a name: Julien Arnaud. */
export function nameFromEmail(email: string): string {
  const words = email
    .slice(0, email.indexOf("@"))
    .split(/[._+-]+/)
    .filter(Boolean);
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") || email;
}

export const Contact = entity("Contact", ContactSchema, {
  join: (contact, customerId: string | null): ContactRow =>
    ContactSchema.parse({ ...contact, customerId }),
});
