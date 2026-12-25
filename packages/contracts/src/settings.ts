/**
 * What an Organization gives to the settings and flags of its apps: one change, as an admin makes
 * it (`admin.settings.*`) and as the CLI sends it to the control plane.
 */
import { z } from "zod";

import { SettingNameSchema } from "./common.ts";
import { GivenSetting, SettingSubject } from "./host-api/settings.ts";

export const SettingChange = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("set"), ...GivenSetting.shape }),
  z.strictObject({ do: z.literal("unset"), name: SettingNameSchema, to: SettingSubject }),
  z.strictObject({
    do: z.literal("order"),
    name: SettingNameSchema,
    /** The teams that have a value, the one that counts first in front. */
    teams: z.array(z.string().max(120)).max(200),
  }),
]);
export type SettingChange = z.infer<typeof SettingChange>;
