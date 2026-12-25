import { expect, test } from "vitest";

import { DEFAULT_TYPES } from "../../../../shared/flow/defaults.ts";
import { codeFor, RequestType } from "./request-type.entity.ts";

const purchase = RequestType.create({ ...DEFAULT_TYPES.find((t) => t.id === "purchase")! });

test("every default type is one the editor would accept", () => {
  for (const type of DEFAULT_TYPES)
    expect(RequestType.edit(RequestType.create({ ...type }), {}).id).toBe(type.id);
  const codes = DEFAULT_TYPES.map((t) => t.code);
  expect(new Set(codes).size).toBe(codes.length);
});

test("a step cannot depend on a question the form does not ask", () => {
  const fields = purchase.fields.filter((f) => f.kind !== "money");
  expect(() => RequestType.edit(purchase, { fields })).toThrow(/amount/);
});

test("the first step has nothing above it", () => {
  const rules = [{ ...purchase.rules[0]!, together: true }];
  expect(() => RequestType.edit(purchase, { rules })).toThrow(/first step/);
});

test("a copy is closed, and its letters are its own", () => {
  const copy = RequestType.copy(purchase, { id: "ty_1", name: "Car", code: "CAR", ownerId: "ada" });
  expect(copy).toMatchObject({ live: false, code: "CAR", rules: purchase.rules });
  expect(codeFor("Purple car", ["PUR"])).toBe("PURA");
  expect(codeFor("Été", [])).toBe("ETE");
});
