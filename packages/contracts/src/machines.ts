/**
 * The machines of an Organization: programs with an account and keys of their own. What its owner
 * changes, as the CLI sends it to the control plane.
 */
import { z } from "zod";

/** How long a key lives, in days: unless said otherwise, and at most. */
export const KEY_DAYS = { default: 365, max: 3 * 365 } as const;

const Name = z.string().max(64);
const Access = z.record(z.string().max(128), z.array(z.string().max(64)).max(64));
const Days = z.int().min(1).max(KEY_DAYS.max).default(KEY_DAYS.default);

/**
 * A service whose signed tokens stand for a key: GitHub Actions, GitLab, Microsoft Entra, any one
 * that speaks OpenID Connect. A token is taken when it says every one of `claims`.
 */
const Trust = z.strictObject({
  issuer: z.string().max(2048),
  /** Whom the tokens are made for, unless it is the address of the Organization. */
  audience: z.string().min(1).max(2048).optional(),
  claims: z.record(z.string().min(1).max(128), z.string().min(1).max(2048)).refine((claims) => {
    const names = Object.keys(claims);
    return names.length > 0 && names.length <= 10 && !names.some((n) => ["iss", "aud"].includes(n));
  }, "Say 1 to 10 claims of the token, other than iss and aud."),
});
export type Trust = z.infer<typeof Trust>;

/** One change. Apps are named by their address (`notes`) or their id, with the levels given. */
export const MachineChange = z.discriminatedUnion("do", [
  // With a trust, it is made without a key.
  z.strictObject({
    do: z.literal("create"),
    name: Name,
    access: Access,
    days: Days,
    trust: Trust.optional(),
  }),
  z.strictObject({ do: z.literal("access"), name: Name, access: Access }),
  z.strictObject({ do: z.literal("stop"), name: Name }),
  z.strictObject({ do: z.literal("start"), name: Name }),
  z.strictObject({ do: z.literal("remove"), name: Name }),
  z.strictObject({ do: z.literal("add-key"), name: Name, days: Days }),
  z.strictObject({ do: z.literal("end-key"), name: Name, key: Name }),
  z.strictObject({ do: z.literal("trust"), name: Name, trust: Trust }),
  z.strictObject({ do: z.literal("end-trust"), name: Name, id: Name }),
]);
export type MachineChange = z.infer<typeof MachineChange>;
