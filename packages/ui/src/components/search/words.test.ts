import { expect, it } from "vitest";

import { marked } from "./words.ts";

const hits = (text: string, typed: string, approximate = false) =>
  marked(text, typed, approximate)
    .filter((piece) => piece.hit)
    .map((piece) => piece.text);

it("marks words without their accents, capitals and plurals, and an unfinished one", () => {
  expect(hits("Étiquettes du dépôt", "etiquette dep")).toEqual(["Étiquettes", "dépôt"]);
  expect(hits("The printer at gate 3", "PRINTERS gate")).toEqual(["printer", "gate"]);
  expect(marked("Label printer", "")).toEqual([{ text: "Label printer", hit: false }]);
});

it("marks a word typed with a mistake only when the result was found that way", () => {
  expect(hits("The printer jams", "pritner")).toEqual([]);
  expect(hits("The printer jams", "pritner", true)).toEqual(["printer"]);
  expect(hits("OPS-142", "ops 143", true)).toEqual(["OPS"]);
});
