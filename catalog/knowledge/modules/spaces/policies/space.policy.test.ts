import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import { Space } from "../domain/entities/space.entity.ts";
import { spacePolicy } from "./space.policy.ts";

const space = Space.create({
  id: "sp_1",
  name: "Operations",
  stamp: "blocs",
  description: "",
  ownerId: "p_ada",
  approval: false,
  verifyMonths: 6,
});

test("its owner and the admins set a space up", () => {
  const manage = spacePolicy.rules["manage"]!;
  expect(manage({ person: testPerson("p_ada") }, space)).toBe(true);
  expect(manage({ person: testPerson("p_bob") }, space)).toBe(false);
  expect(manage({ person: testPerson("p_root", { levels: ["admin"] }) }, space)).toBe(true);
});
