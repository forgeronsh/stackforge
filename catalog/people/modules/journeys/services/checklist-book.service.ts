// The checklists: those that HR wrote, over the ones People comes with.
import { service, type Context } from "@stackforge/sdk";

import { DEFAULT_CHECKLISTS, type ChecklistRow } from "../domain/entities/checklist.entity.ts";

export const checklistBook = service("checklistBook", ({ checklists }: Context) => ({
  all: async (): Promise<ChecklistRow[]> => {
    const written: ChecklistRow[] = await checklists.list({ orderBy: { name: "a-z" } });
    const left = DEFAULT_CHECKLISTS.filter((d) => !written.some((w) => w.id === d.id));
    return [...left, ...written];
  },
}));
