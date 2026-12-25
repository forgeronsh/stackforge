// The pipeline as it is: what was set, or what a new CRM starts with. The default stages are
// written down the first time that someone changes one.
import { domainError, service } from "@stackforge/sdk";

import { DEFAULT_SETTINGS, type CrmSettingsRow } from "../domain/entities/crm-settings.entity.ts";
import { DEFAULT_STAGES, type StageRow } from "../domain/entities/stage.entity.ts";

export interface Board {
  /** In the order of the pipeline, won and lost last. */
  stages(): Promise<StageRow[]>;
  stage(id: string): Promise<StageRow>;
  settings(): Promise<CrmSettingsRow>;
  /** The stages, all in the table from now on. */
  own(): Promise<StageRow[]>;
}

export const board = service("board", ({ stages, settings }): Board => {
  const list = () => stages.list({ orderBy: { position: "asc" } }) as Promise<StageRow[]>;
  const all = async () => {
    const rows = await list();
    return rows.length === 0 ? DEFAULT_STAGES.map((s) => ({ ...s })) : rows;
  };
  return {
    stages: all,
    async stage(id) {
      const found = (await all()).find((s) => s.id === id);
      if (found === undefined) throw domainError("NOT_FOUND", "This stage no longer exists.");
      return found;
    },
    settings: async () => (await settings.find("crm")) ?? DEFAULT_SETTINGS,
    async own() {
      const rows = await list();
      return rows.length === 0 ? stages.insertMany(DEFAULT_STAGES.map((s) => ({ ...s }))) : rows;
    },
  };
});
