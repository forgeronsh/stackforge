// What the pipeline offers the other modules of the CRM: its stages, its settings, its targets,
// and the two writes that also move deals (`records` runs them).
import { domainError, publicApi } from "@stackforge/sdk";

import type { CrmSettingsRow } from "./domain/entities/crm-settings.entity.ts";
import type { StageRow } from "./domain/entities/stage.entity.ts";
import { targetOf, type TargetRow } from "./domain/entities/target.entity.ts";
import type { Board } from "./services/board.service.ts";

export { Stage } from "./domain/entities/stage.entity.ts";
export type { StageRow } from "./domain/entities/stage.entity.ts";
export type { CrmSettingsRow } from "./domain/entities/crm-settings.entity.ts";

export interface PipelineApi {
  stages(): Promise<StageRow[]>;
  stage(id: string): Promise<StageRow>;
  settings(): Promise<CrmSettingsRow>;
  /** Whether emails can come in the CRM. */
  receives(): Promise<boolean>;
  target(quarter: string): Promise<number | null>;
  /** Puts an open stage in the trash; gives the stage that takes its deals. */
  removeStage(id: string): Promise<{ stage: StageRow; to: StageRow }>;
  restoreStage(id: string): Promise<StageRow>;
}

export const pipelineApi = publicApi("pipeline", (ctx): PipelineApi => {
  const board = ctx.board as Board;
  return {
    stages: () => board.stages(),
    stage: (id) => board.stage(id),
    settings: () => board.settings(),
    receives: () => board.receives(),
    target: async (quarter) => targetOf((await ctx.targets.list()) as TargetRow[], quarter),
    async removeStage(id) {
      const open = (await board.own()).filter((s) => s.end === null);
      const at = open.findIndex((s) => s.id === id);
      const stage = open[at];
      if (stage === undefined)
        throw domainError("NOT_FOUND", "This stage does not exist, or cannot be deleted.");
      const to = open[at - 1] ?? open[at + 1];
      if (to === undefined) throw domainError("CONFLICT", "A pipeline keeps one open stage.");
      await ctx.stages.delete(id);
      return { stage, to };
    },
    restoreStage: (id) => ctx.stages.restore(id),
  };
});

/** The queries that pages call, as types (nothing of the server reaches them). */
export type { getSetup } from "./queries/get-setup.query.ts";
export type { orderStages } from "./actions/order-stages.action.ts";
export type { saveSettings } from "./actions/save-settings.action.ts";
export type { saveStage } from "./actions/save-stage.action.ts";
export type { setTarget } from "./actions/set-target.action.ts";
