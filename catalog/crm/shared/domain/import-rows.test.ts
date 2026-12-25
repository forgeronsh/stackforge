import { expect, test } from "vitest";

import { chunks, guess, sizeOf, toRow } from "./import-rows.ts";

const fields = [
  { id: "f1", label: "Contract ends", type: "date" },
  { id: "f2", label: "Pallets", type: "number" },
  { id: "f3", label: "Tier", type: "choice", options: ["Gold", "Silver"] },
];

test("columns go where their name says, each target once", () => {
  expect(guess(["Name", "Site", "Town", "Contract ends", "Company", "Comment"], fields)).toEqual([
    "name",
    "website",
    "city",
    "custom:f1",
    "",
    "",
  ]);
});

test("a line becomes a company", () => {
  const targets = ["name", "size", "type", "custom:f1", "custom:f2", "custom:f3", ""];
  expect(
    toRow(["Halte", "12", "customer", "31/1/2027", "1 200,5", "gold", "x"], targets, fields),
  ).toEqual({
    name: "Halte",
    website: null,
    what: "",
    city: "",
    type: "Customer",
    size: "11-50",
    custom: { f1: "2027-01-31", f2: 1200.5, f3: "Gold" },
  });
});

test("what cannot be read is left out", () => {
  const targets = ["name", "size", "type", "custom:f1", "custom:f2", "custom:f3"];
  const row = toRow(["Halte", "many", "friend", "soon", "lots", "Bronze"], targets, fields);
  expect(row).toMatchObject({ size: null, type: null, custom: {} });
});

test("sizes and chunks", () => {
  expect([sizeOf("10"), sizeOf("51-200"), sizeOf("9000")]).toEqual(["1-10", "51-200", "500+"]);
  expect(chunks([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
});
