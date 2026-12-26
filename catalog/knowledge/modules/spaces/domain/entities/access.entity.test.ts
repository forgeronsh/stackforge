import { expect, test } from "vitest";

import { Access, type AccessRow } from "./access.entity.ts";

const line = (subject: string, role: AccessRow["role"]) =>
  Access.create({ id: `${subject}`, spaceId: "sp_1", subject, role });

test("the strongest of the roles someone holds wins", () => {
  const lines = [line("everyone", "read"), line("team:ops", "edit"), line("p_cy", "comment")];
  const best = (subjects: string[]) => Access.best(lines[0]!, lines, subjects);
  expect(best(["everyone", "team:ops"])).toBe("edit");
  expect(best(["everyone", "p_cy"])).toBe("comment");
  expect(best(["team:sales"])).toBeNull();
});
