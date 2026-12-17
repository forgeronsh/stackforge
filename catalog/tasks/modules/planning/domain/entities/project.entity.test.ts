import { expect, test } from "vitest";

import { Project, type ProjectRow } from "./project.entity.ts";

const now = new Date("2027-01-04T09:00:00Z");
const project = (values: Partial<ProjectRow> = {}): ProjectRow =>
  Project.create({
    id: "pj_1",
    name: "Lyon depot 2027",
    summary: "",
    description: "",
    color: "#5e6ad2",
    teamIds: ["tm_1"],
    leadId: null,
    memberIds: [],
    priority: 0,
    startDate: null,
    targetDate: null,
    status: "planned",
    health: null,
    initiativeIds: [],
    startedAt: null,
    completedAt: null,
    canceledAt: null,
    archivedAt: null,
    ...values,
  });

test("a project ends after it starts and has a team", () => {
  expect(() =>
    Project.edit(project(), { startDate: "2027-03-01", targetDate: "2027-02-01" }),
  ).toThrow(/after/);
  expect(() => Project.edit(project(), { teamIds: [] })).toThrow(/too_small|at least/i);
  expect(Project.edit(project(), { teamIds: ["tm_1", "tm_1", "tm_2"] }).teamIds).toEqual([
    "tm_1",
    "tm_2",
  ]);
});

test("statuses keep their dates", () => {
  const started = Project.setStatus(project(), "started", now);
  expect(started.startedAt).toEqual(now);
  const done = Project.setStatus(started, "completed", now);
  expect(done).toMatchObject({ completedAt: now, startedAt: now });
  expect(Project.setStatus(done, "started", now).completedAt).toBeNull();
  expect(Project.includesTeam(done, "tm_1")).toBe(true);
});

test("an archived project does not change", () => {
  const archived = Project.archive(project(), now);
  expect(() => Project.edit(archived, { name: "X" })).toThrow(/Restore/);
  expect(Project.restore(archived).archivedAt).toBeNull();
});
