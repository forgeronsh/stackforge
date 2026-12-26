import { expect, test } from "vitest";

import { BLANK } from "../value-objects/page-content.vo.ts";
import { Version } from "./version.entity.ts";

const at = (time: string) => new Date(`2027-01-01T${time}Z`);

test("one person's work is one line of the history, until a pause, a name or someone else", () => {
  const version = Version.create({
    id: "vr_1",
    pageId: "pg_1",
    number: 1,
    authorId: "p_ada",
    withIds: [],
    startedAt: at("09:00:00"),
    savedAt: at("09:10:00"),
    summary: "",
    name: null,
    content: { ...BLANK, content: [...BLANK.content] },
  });
  expect(Version.goesOn(version, ["p_ada"], at("09:39:00"))).toBe(true);
  expect(Version.goesOn(version, ["p_ada"], at("09:41:00"))).toBe(false);
  expect(Version.goesOn(version, ["p_bob"], at("09:11:00"))).toBe(false);
  expect(Version.goesOn(version, ["p_bob"], at("09:11:00"), true)).toBe(true);
  expect(Version.goesOn(version, ["p_bob"], at("09:13:00"), true)).toBe(false);
  expect(Version.joinedBy(version, ["p_bob", "p_ada"])).toEqual(["p_bob"]);
  expect(Version.goesOn({ ...version, name: "Before the move" }, ["p_ada"], at("09:11:00"))).toBe(
    false,
  );
  expect(Version.goesOn({ ...version, savedAt: at("12:00:00") }, ["p_ada"], at("12:01:00"))).toBe(
    false,
  );
});
