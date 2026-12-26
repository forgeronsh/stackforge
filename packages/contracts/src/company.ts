/**
 * Sign-in with the company's own accounts (OpenID Connect), and its directory (SCIM). What the owner of an Organization
 * changes, as the CLI sends it to the control plane.
 */
import { z } from "zod";

/** One change. The secret is kept sealed and never told again. */
export const CompanyChange = z.discriminatedUnion("do", [
  z.strictObject({
    do: z.literal("set"),
    /** Who vouches for the people, as its own documents write it. */
    issuer: z.string().max(512),
    client_id: z.string().min(1).max(512),
    client_secret: z.string().min(1).max(4096),
    /** What the button of the sign-in page says. */
    name: z.string().trim().min(1).max(40).optional(),
    /** Google: the Workspace whose accounts sign in, by its main domain. */
    domain: z.string().max(253).optional(),
    /** Whether a member is recognized by their address, the first time only. */
    by_address: z.boolean(),
  }),
  z.strictObject({ do: z.literal("require"), on: z.boolean() }),
  z.strictObject({ do: z.literal("remove") }),
  /** Whether an assistant that the company approves connects without asking each member. */
  z.strictObject({ do: z.literal("assistants"), on: z.boolean() }),
  /** The company's directory (SCIM): on makes a new token, off ends it. */
  z.strictObject({ do: z.literal("directory"), on: z.boolean() }),
]);
export type CompanyChange = z.infer<typeof CompanyChange>;
