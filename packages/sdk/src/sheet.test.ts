import { describe, expect, it } from "vitest";

import { readSheet, sheetNames, writeSheet, type Sheet, type SheetRow } from "./index.ts";
import { storedCell } from "./runtime/xlsx-write.ts";

const bytesOf = async (sheets: Sheet | Sheet[]) =>
  new Uint8Array(await new Response(writeSheet(sheets)).arrayBuffer());
const rowsOf = async (file: Uint8Array | ReadableStream<Uint8Array>, sheet?: string) => {
  const all: SheetRow[] = [];
  for await (const row of readSheet(file, sheet === undefined ? {} : { sheet })) all.push(row);
  return all;
};
const cellsOf = async (...given: Parameters<typeof rowsOf>) =>
  (await rowsOf(...given)).map(({ cells }) => cells);

/** A ZIP by hand, to say in it what no program says. */
async function zip(files: Record<string, string>, sizes: Record<string, number> = {}) {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const packed = Buffer.from(
      await new Response(
        new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw")),
      ).arrayBuffer(),
    );
    const size = sizes[name] ?? Buffer.byteLength(text);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.write(name, 30);
    const entry = Buffer.alloc(46 + name.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(size, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    entry.write(name, 46);
    parts.push(local, packed);
    directory.push(entry);
    at += local.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(directory.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, ...directory, end]));
}

const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships";
const workbook = (sheets: string, strings = "<si><t>Hello</t></si>") => ({
  "[Content_Types].xml": "<Types/>",
  "_rels/.rels": `<Relationships xmlns="${PACKAGE}"><Relationship Id="r" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  "xl/workbook.xml": `<workbook xmlns:r="${RELS}"><sheets>${sheets}</sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${PACKAGE}"><Relationship Id="a" Type="${RELS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="b" Type="${RELS}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="s" Type="${RELS}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
  "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
  "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row r="3"><c r="B3" t="s"><v>0</v></c></row></sheetData></worksheet>`,
  "xl/sharedStrings.xml": `<sst>${strings}</sst>`,
});
const TWO = `<sheet name="Secret" sheetId="1" state="hidden" r:id="a"/><sheet name="R&amp;D &lt;1&gt;" sheetId="2" r:id="b"/>`;

describe("writeSheet() and readSheet()", () => {
  it("gives back what was written", async () => {
    const day = new Date("2026-12-31T00:00:00Z");
    const moment = new Date("2026-12-31T14:30:00Z");
    const file = await bytesOf({
      name: "Sales",
      columns: ["A", { title: "B", width: 30, format: "0.00%" }, "C", "D"],
      rows: [
        ["Café <é> & 😀", 0.25, day, moment],
        ["=1+1", -3, true, null],
        [["x", "y"], 12n, { a: 1 }, undefined],
        [" two\nlines ", Number.NaN, 10n ** 20n, new Date("1850-01-01T00:00:00Z")],
        ["a\u0000b", 1e21, false, ""],
      ],
    });
    const [titles, ...rows] = await cellsOf(file);
    expect(titles).toEqual(["A", "B", "C", "D"]);
    expect(rows.map((row) => [...row, null, null].slice(0, 4))).toEqual([
      ["Café <é> & 😀", 0.25, day, moment],
      ["=1+1", -3, true, null],
      ["x, y", 12, '{"a":1}', null],
      [" two\nlines ", "NaN", "100000000000000000000", "1850-01-01T00:00:00.000Z"],
      ["a\u0000b", 1e21, false, null],
    ]);
  });

  it("writes several sheets from rows that come as they are read", async () => {
    async function* rows() {
      for (let n = 1; n <= 3000; n += 1) yield [n, { formula: `=A${n + 1}*2` }];
    }
    const name = "A very long name: with [signs] and more";
    const quoted = "'The thirty first character is' cut";
    const file = await bytesOf([
      { name, columns: ["N", "Twice"], rows: rows() },
      { name, columns: ["N"], rows: [["x".repeat(40_000)]] },
      { name: quoted, columns: ["N"], rows: [] },
    ]);
    const names = await sheetNames(file);
    expect(names).toEqual([
      "A very long name  with  signs",
      "A very long name  with  sig 2",
      "The thirty first character is",
    ]);
    expect(await cellsOf(file)).toHaveLength(3001);
    const [, [long]] = (await cellsOf(new Blob([file]).stream(), names[1])) as [unknown, string[]];
    expect(long).toHaveLength(32_767);
    expect(() => writeSheet([])).toThrow("one sheet");
  });

  it("reads the first sheet in sight, and says which there are", async () => {
    const file = await zip(workbook(TWO));
    expect(await sheetNames(file)).toEqual(["R&D <1>"]);
    expect(await rowsOf(file)).toEqual([{ line: 3, cells: [null, "Hello"] }]);
    await expect(cellsOf(file, "Secret")).rejects.toThrow("it has `R&D <1>`");
  });

  it("reads what Excel writes in its own ways", async () => {
    const strings =
      "<!-- > --><si><r><rPr><b/></rPr><t>Rich</t></r><r><t xml:space='preserve'> text</t></r><rPh><t>no</t></rPh></si>" +
      "<si><t/></si><x:si><x:t><![CDATA[a < b & c]]></x:t></x:si><si><t>_x005F_x0041_</t></si>";
    const styles =
      `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="[$-40C]d\\ mmm&quot;.&quot;"/><numFmt numFmtId="165" formatCode="[h]:mm"/>` +
      `<numFmt numFmtId="166" formatCode='0.0" days"'/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs>` +
      `<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>`;
    const cells =
      `<row r="2"><c t="s"><v>0</v></c><c t="s"><v>1</v></c><c t="s"><v>2</v></c><c t="s"><v>3</v></c><c r="F2" t="s"><v>9</v></c></row>` +
      `<row><c s="0"><v>46387</v></c><c s="1"><v>46387</v></c><c s="2"><v>46387.75</v></c><c s="3"><v>1.5</v></c><c s="4"><v>2</v></c><c s="1"><v>1</v></c></row>` +
      `<row r="9"><c t="str"><f>A1&amp;"&gt;"</f><v>x&gt;</v></c><c t="e"><v>#N/A</v></c><c t="b"><v>1</v></c><c t="d"><v>2026-12-31</v></c><c t="inlineStr"><is><t>in</t></is></c><c><f>1</f></c></row>`;
    const files = {
      ...workbook(`<sheet name='One' sheetId="1" r:id="a"/>`, strings),
      "xl/styles.xml": styles,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet><sheetData>${cells}</sheetData></worksheet>`,
    };
    const rels = "xl/_rels/workbook.xml.rels" as const;
    files[rels] = files[rels].replace(
      "</",
      `<Relationship Id="t" Type="${RELS}/styles" Target="/xl/styles.xml"/></`,
    );
    const day = new Date("2026-12-31T00:00:00Z");
    expect(await rowsOf(await zip(files))).toEqual([
      { line: 2, cells: ["Rich text", null, "a < b & c", "_x0041_"] },
      {
        line: 3,
        cells: [46_387, day, new Date("2026-12-31T18:00:00Z"), 1.5, 2, new Date("1900-01-01")],
      },
      { line: 9, cells: ["x>", "#N/A", true, day, "in"] },
    ]);
    const main = files["xl/workbook.xml"].replace("<sheets", `<workbookPr date1904="1"/><sheets`);
    const [, dates] = await cellsOf(await zip({ ...files, "xl/workbook.xml": main }));
    expect(dates?.[1]).toEqual(new Date("2031-01-01T00:00:00Z"));
  });

  it("refuses what is no workbook, and says what to do", async () => {
    const refused = async (file: Uint8Array, message: string) =>
      expect(cellsOf(file)).rejects.toThrow(message);
    await refused(new TextEncoder().encode("a;b"), "not an Excel workbook");
    await refused(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), "password");
    await refused(await zip({ "word/document.xml": "<a/>" }), "not an .xlsx workbook");
    const whole = await bytesOf({ name: "S", columns: ["A"], rows: [[1], [2]] });
    await refused(whole.subarray(0, whole.length - 30), "damaged");
    const cut = whole.slice();
    cut.fill(0, 40, 200);
    await refused(cut, "damaged");
    await refused(new Uint8Array(20 * 1024 ** 2 + 1), "20 MB");
  });

  it("does not unpack a small file that holds a huge one", async () => {
    const strings = `<si><t>${"a".repeat(40 * 1024 ** 2)}</t></si>`;
    const honest = await zip(workbook(TWO, strings));
    expect(honest.length).toBeLessThan(100_000);
    await expect(cellsOf(honest)).rejects.toThrow("holds too much");
    // It lies about its size: no more than what it says is read.
    const lying = await zip(workbook(TWO, strings), { "xl/sharedStrings.xml": 100 });
    await expect(cellsOf(lying)).rejects.toThrow("damaged");
    const silent = await zip(workbook(TWO, strings), { "xl/sharedStrings.xml": 0 });
    await expect(cellsOf(silent)).rejects.toThrow("damaged");
  });

  it("never makes a formula of what a table holds", () => {
    expect(storedCell({ formula: "HYPERLINK(1)" })).toBe('{"formula":"HYPERLINK(1)"}');
    expect(storedCell("2026-02-30")).toBe("2026-02-30");
    expect(storedCell("2026-02-28")).toEqual(new Date("2026-02-28T00:00:00Z"));
  });
});
