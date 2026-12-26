import { expect, test } from "vitest";

import { draftOf, EMPTY, keepDraft, mention, mentionAt, mentioned } from "./drafts.ts";

test("a draft is kept by ticket, an empty one is forgotten", () => {
  const draft = { ...EMPTY, text: "Hello" };
  keepDraft(1, draft);
  expect(draftOf(1)).toBe(draft);
  expect(draftOf(2)).toBe(EMPTY);
  keepDraft(1, { ...draft, text: "" });
  expect(draftOf(1)).toBe(EMPTY);
});

test("typing a name after an @ is seen, an address is not", () => {
  expect(mentionAt("Ask @lé", 7)).toBe("lé");
  expect(mentionAt("Ask @Léa Mar", 12)).toBe("Léa Mar");
  expect(mentionAt("@", 1)).toBe("");
  expect(mentionAt("tom@moreau", 10)).toBeNull();
});

test("choosing a name writes it whole, and calls the person in", () => {
  const { text, at } = mention("Ask @lé now", 7, "Léa Martin");
  expect(text).toBe("Ask @Léa Martin  now");
  expect(text.slice(at)).toBe(" now");
  const people = [
    { id: "p_1", name: "Léa Martin" },
    { id: "p_2", name: "Tom" },
  ];
  expect(mentioned(text, people)).toEqual(["p_1"]);
});
