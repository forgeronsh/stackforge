import { expect, test } from "vitest";

import { CompanyList, Listed } from "./company-list.entity.ts";

const list = {
  id: "li_1",
  name: "Renewals",
  steps: [
    { id: "a", name: "To do" },
    { id: "b", name: "Done" },
  ],
};

test("a company whose step was deleted is back in the first one", () => {
  expect(CompanyList.stepOf(list, "b")).toBe("b");
  expect(CompanyList.stepOf(list, "gone")).toBe("a");
});

test("a list keeps a step, a note is short", () => {
  expect(() => CompanyList.create({ ...list, steps: [] })).toThrow(/steps/);
  const row = { id: "lr_1", listId: "li_1", companyId: "co_1", stepId: "a", position: 1 };
  expect(Listed.create({ ...row, note: " Ends Feb 28 " }).note).toBe("Ends Feb 28");
  expect(() => Listed.create({ ...row, note: "x".repeat(201) })).toThrow(/note/);
});
