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

/** One change. Apps are named by their address (`notes`) or their id, with the levels given. */
export const MachineChange = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("create"), name: Name, access: Access, days: Days }),
  z.strictObject({ do: z.literal("access"), name: Name, access: Access }),
  z.strictObject({ do: z.literal("stop"), name: Name }),
  z.strictObject({ do: z.literal("start"), name: Name }),
  z.strictObject({ do: z.literal("remove"), name: Name }),
  z.strictObject({ do: z.literal("add-key"), name: Name, days: Days }),
  z.strictObject({ do: z.literal("end-key"), name: Name, key: Name }),
]);
export type MachineChange = z.infer<typeof MachineChange>;
