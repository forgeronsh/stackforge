import { z } from "zod";

/** A value a header carries: printable, on one line. */
const HeaderText = z
  .string()
  .min(1)
  .max(16_384)
  .regex(/^[ -~]+$/);

export const connectionAuthKinds = ["none", "bearer", "basic", "header"] as const;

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
]);
export type ConnectionAuth = z.infer<typeof ConnectionAuth>;

/**
 * Where a connector leads and how to prove who calls: what the Vault keeps for one connector of
 * one app. Every call goes under `url`, whose rules are the host's (https, a public name).
 */
export const Connection = z.strictObject({
  url: z.string().min(1).max(2048),
  auth: ConnectionAuth,
});
export type Connection = z.infer<typeof Connection>;
