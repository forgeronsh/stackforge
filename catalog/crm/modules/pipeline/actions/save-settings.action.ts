import { action } from "@stackforge/sdk";

import { CrmSettings } from "../domain/entities/crm-settings.entity.ts";
import type { Board } from "../services/board.service.ts";

export const saveSettings = action(
  {
    name: "pipeline.saveSettings",
    description:
      "Change the settings of the CRM: the reasons of loss, the currency of the amounts, who changes a deal, who imports, exports and deletes, where answers to emails go, whether emails show who writes. What is left out stays.",
    access: "manage",
    input: CrmSettings.omit({ id: true }).partial(),
    output: CrmSettings,
  },
  async (set, ctx) => {
    const now = await (ctx.board as Board).settings();
    const next = CrmSettings.change(now, set);
    ctx.audit.record("settings.changed", { fields: Object.keys(set) });
    await ctx.realtime.publish("crm", "changed");
    return ctx.settings.save(next);
  },
);
