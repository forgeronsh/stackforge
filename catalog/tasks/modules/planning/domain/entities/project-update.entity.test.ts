import { expect, test } from "vitest";

import { ProjectUpdate } from "./project-update.entity.ts";

test("an update says the health and has a text", () => {
  const base = {
    id: "pu_1",
    projectId: "pj_1",
    authorId: "p_ada",
    health: "atRisk" as const,
    body: "Late",
    at: new Date(),
  };
  expect(ProjectUpdate.create(base).health).toBe("atRisk");
  expect(() => ProjectUpdate.create({ ...base, body: "" })).toThrow(/too_small|at least/i);
});
