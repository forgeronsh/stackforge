// What the managers set for the whole CRM, in one row.
import { entity, z } from "@stackforge/sdk";

const SettingsFields = z.object({
  id: z.literal("crm"),
  /** Why a deal is lost: what the CRM offers to choose from. */
  reasons: z.array(z.string().trim().min(1).max(60)).max(30),
  /** The one currency of the amounts, as ISO writes it. */
  currency: z.string().regex(/^[A-Z]{3}$/, "Write the currency in three letters, like EUR."),
  changeDeals: z.enum(["all", "owner"]),
  manage: z.enum(["all", "managers"]),
  /** Where the answers to the emails of the CRM go, instead of the activity. */
  replyTo: z.email().nullable(),
  /** Whether an email shows the name of the member who writes it. */
  showName: z.boolean(),
});
export type CrmSettingsRow = z.output<typeof SettingsFields>;

export const CrmSettings = entity("CrmSettings", SettingsFields, {
  /** The reasons, without the same one twice. */
  change: (settings: CrmSettingsRow, set: Partial<Omit<CrmSettingsRow, "id">>): CrmSettingsRow => {
    const next = { ...settings, ...set };
    const seen = new Set<string>();
    const reasons = next.reasons.filter((reason) => {
      const key = reason.trim().toLowerCase();
      return !seen.has(key) && seen.add(key);
    });
    return SettingsFields.parse({ ...next, reasons });
  },
});

export const DEFAULT_SETTINGS: CrmSettingsRow = {
  id: "crm",
  reasons: ["Price", "Chose a competitor", "No budget", "Timing"],
  currency: "EUR",
  changeDeals: "all",
  manage: "managers",
  replyTo: null,
  showName: true,
};
