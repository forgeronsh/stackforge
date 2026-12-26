import { z } from "zod";

import { SettingNameSchema } from "../common.ts";
import { Timestamp } from "./values.ts";

export const SettingName = SettingNameSchema;

/** Whom a value is for: all, a team, or one person. */
export const SettingSubject = z
  .string()
  .max(140)
  .regex(/^(everyone|team:.+|person:.+)$/);

/** A value given to a setting or a flag, as it was given: the app's own schema judges it. */
export const GivenSetting = z.strictObject({
  name: SettingNameSchema,
  to: SettingSubject,
  value: z.json(),
  /** Of everyone, and for a flag: it is on for this part of the people only. */
  percent: z.int().min(0).max(100).optional(),
  /** Of everyone: nothing closer to a person counts. */
  locked: z.boolean().optional(),
});
/** The same, as an admin reads it under the setting it was given to. */
export const SetValue = GivenSetting.omit({ name: true }).extend({
  updated_at: Timestamp,
  updated_by: z.string(),
  /** Why the running version refuses it: the app passes it over, and the next one counts. */
  problem: z.string().optional(),
});
export type SetValue = z.infer<typeof SetValue>;

export type GivenSetting = z.infer<typeof GivenSetting>;
