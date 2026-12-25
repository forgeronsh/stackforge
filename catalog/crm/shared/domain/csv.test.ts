import { expect, test } from "vitest";

import { decodeText, parseCsv } from "./csv.ts";

test("reads commas, semicolons and tabs", () => {
  const rows = [
    ["Name", "City"],
    ["Halte", "Lyon"],
  ];
  for (const mark of [",", ";", "\t"])
    expect(parseCsv(rows.map((row) => row.join(mark)).join("\r\n"))).toEqual(rows);
});

test("keeps separators, quotes and new lines that are inside quotes", () => {
  expect(parseCsv('\uFEFFName;Note\n"Halte; Studio";"said ""yes""\nthen left"\n\n')).toEqual([
    ["Name", "Note"],
    ["Halte; Studio", 'said "yes"\nthen left'],
  ]);
});

test("keeps an empty last cell, and reads lines ended by a lone return", () => {
  expect(parseCsv("a,b\r1,\r")).toEqual([
    ["a", "b"],
    ["1", ""],
  ]);
});

test("reads UTF-8, and the encoding of an older Excel", () => {
  const utf8 = new TextEncoder().encode("Vélo");
  expect(decodeText(utf8.buffer as ArrayBuffer)).toBe("Vélo");
  expect(decodeText(new Uint8Array([0x56, 0xe9, 0x6c, 0x6f]).buffer)).toBe("Vélo");
});
