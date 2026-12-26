import { z } from "zod";

/** A value a header carries: printable, on one line. */
const HeaderText = z
  .string()
  .min(1)
  .max(16_384)
  .regex(/^[ -~]+$/);

export const connectionAuthKinds = ["none", "bearer", "basic", "header", "oauth2"] as const;

/** What proves to the other side who calls: the host adds it to each call. */
export const ConnectionAuth = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  /** `Authorization: Bearer <token>`. */
  z.strictObject({ kind: z.literal("bearer"), token: HeaderText }),
  /** `Authorization: Basic ...`. */
  z.strictObject({
    kind: z.literal("basic"),
    username: z.string().min(1).max(1024),
    password: z.string().max(4096),
  }),
  /** A header of the service's own (`X-Api-Key`). */
  z.strictObject({
    kind: z.literal("header"),
    name: z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_|~-]{1,128}$/),
    value: HeaderText,
  }),
  /**
   * An OAuth 2.0 service of the admin's choice, and the client it registered for the
   * Organization. A connector never calls with this: an account connected through it has a
   * bearer token of its own, which the host renews.
   */
  z.strictObject({
    kind: z.literal("oauth2"),
    authorize_url: z.string().min(1).max(2048),
    token_url: z.string().min(1).max(2048),
    client_id: HeaderText,
    client_secret: HeaderText,
    /** Where the token address reads the client: in the form (`body`), or as `basic`. */
    client_auth: z.enum(["body", "basic"]).default("body"),
  }),
]);
export type ConnectionAuth = z.infer<typeof ConnectionAuth>;

/**
 * Where a connector leads and how to prove who calls: what the Vault keeps for one connector of
 * one app. Every call goes under `url`, whose rules are the host's (https, a public name).
 */
export const Connection = z.strictObject({
  url: z.string().min(1).max(2048),
  auth: ConnectionAuth,
  /** For an account connected with OAuth: whose it is, and what else its token opens. */
  account: z
    .strictObject({
      /** The address of the account, when its service tells it. */
      label: z.string().max(320).nullable(),
      /** The other hosts of the service (`*.googleapis.com`). */
      hosts: z.array(z.string().min(1).max(253)).max(20),
    })
    .optional(),
});
export type Connection = z.infer<typeof Connection>;

/** The services whose addresses the host knows: an admin gives a client only. */
export const oauthProviders = ["google", "microsoft"] as const;
export type OAuthProvider = (typeof oauthProviders)[number];

/** The client an admin registered at a provider, for every app of the Organization. */
export const OAuthClient = z.strictObject({
  client_id: HeaderText,
  client_secret: HeaderText,
  /** Microsoft: the tenant whose accounts connect. Absent, any work or school account. */
  tenant: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/)
    .optional(),
});
export type OAuthClient = z.infer<typeof OAuthClient>;
