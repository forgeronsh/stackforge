import { describe, expect, it } from "vitest";

import { csvFormat, csvLine, csvRows, dayFirst, decimalMark, readDate, readNumber } from "./csv.ts";

/** A file that arrives in parts of a few bytes, cut anywhere. */
const file =
  (bytes: Uint8Array, part = 3) =>
  async () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += part) controller.enqueue(bytes.slice(i, i + part));
        controller.close();
      },
    });
const utf8 = (text: string) => new TextEncoder().encode(text);
const read = async (bytes: Uint8Array) => {
  const open = file(bytes);
  const format = await csvFormat(open);
  const rows = [];
  for await (const row of csvRows(await open(), format)) rows.push(row);
  return { format, rows };
};

describe("csv", () => {
  it("reads what Excel saves in French", async () => {
    const bytes = Uint8Array.from("Société;Montant\r\nÉlan, SA;1 234,56\r\n", (c) =>
      c.charCodeAt(0),
    );
    expect(await read(bytes)).toEqual({
      format: { encoding: "windows-1252", delimiter: ";" },
      rows: [
        { line: 1, cells: ["Société", "Montant"] },
        { line: 2, cells: ["Élan, SA", "1 234,56"] },
      ],
    });
  });

  it("reads UTF-8 with its mark, quotes, line breaks in a cell and empty lines", async () => {
    const { format, rows } = await read(
      utf8('\ufeffname,note\r\n"a ""b"", c","two\r\nlines"\r\n\r\n,\r\nélan,\rlast,x'),
    );
    expect(format).toEqual({ encoding: "utf-8", delimiter: "," });
    expect(rows).toEqual([
      { line: 1, cells: ["name", "note"] },
      { line: 2, cells: ['a "b", c', "two\r\nlines"] },
      { line: 6, cells: ["élan", ""] },
      { line: 7, cells: ["last", "x"] },
    ]);
    const wide = Uint8Array.from([0xff, 0xfe, ...[..."a\tb"].flatMap((c) => [c.charCodeAt(0), 0])]);
    expect((await read(wide)).rows).toEqual([{ line: 1, cells: ["a", "b"] }]);
  });

  it("says where a quote is not closed", async () => {
    await expect(read(utf8('a,b\n"c,d\n'))).rejects.toThrow("line 2");
  });

  it("knows how a column writes its numbers", () => {
    expect(decimalMark(["12", "1,234", "3,5"])).toBe(",");
    expect(decimalMark(["1,234.50"])).toBe(".");
    expect(decimalMark(["1.234.567"])).toBe(",");
    expect(decimalMark(["0,125"])).toBe(",");
    expect(decimalMark(["12", "1,234"])).toBeUndefined();
    expect(readNumber("1\u202f234,56 €", ",")).toBe(1234.56);
    expect(readNumber("(1,234.5)", ".")).toBe(-1234.5);
    expect(readNumber("-3", ",")).toBe(-3);
    for (const wrong of ["", "12a", "1,2,3", "-", "1.23", "12,34,567"])
      expect(readNumber(wrong, ",")).toBeUndefined();
  });

  it("asks which is the day only when no date tells", () => {
    expect(dayFirst(["01/02/2026", "31/12/2026"])).toBe(true);
    expect(dayFirst(["12/31/2026"])).toBe(false);
    expect(dayFirst(["01/02/2026", "2026-12-31"])).toBeUndefined();
    expect(readDate("31/12/2026", true)?.toISOString()).toBe("2026-12-31T00:00:00.000Z");
    expect(readDate("2026-12-31 14:30", true)?.toISOString()).toBe("2026-12-31T14:30:00.000Z");
    for (const wrong of ["31/02/2026", "31/12/26", "soon", "13/13/2026"])
      expect(readDate(wrong, true)).toBeUndefined();
  });

  it("writes cells that no spreadsheet runs", () => {
    expect(csvLine(["=1+1", -5, "-5", 'a "b"', "x,y", null, true, ["a", "b"]])).toBe(
      `'=1+1,-5,'-5,"a ""b""","x,y",,true,"a, b"\r\n`,
    );
  });

  it("reads back what it writes, without the apostrophes it added", async () => {
    const cells = ["+33 1 23 45 67 89", "=1+1", "'quoted'", "- a, b"];
    const { rows } = await read(utf8(csvLine(["a", "b", "c", "d"]) + csvLine(cells)));
    expect(rows[1]!.cells).toEqual(cells);
  });
});
