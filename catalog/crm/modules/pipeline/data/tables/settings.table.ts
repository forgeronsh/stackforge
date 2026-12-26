import { table } from "@stackforge/sdk";

import { CrmSettings } from "../../domain/entities/crm-settings.entity.ts";

export const settings = table("settings", {
  description: "The settings of the CRM, in one row. Empty until someone changes the default ones.",
  row: CrmSettings,
});
