# Excel files

An app reads and writes Excel workbooks (`.xlsx`). Rows that go in or out of a table take `importer()`
and `exporter()`; any other file takes `readSheet` and `writeSheet`.

## In and out of a table

```ts
// modules/companies/actions/import.action.ts
import { importer, z } from "@stackforge/sdk";

export const importCompanies = importer(
  {
    name: "companies.import",
    description: "Imports companies from a file.",
    access: "write",
    into: "companies",
    row: z.object({ name: z.string().min(1), since: z.date().nullable() }),
    match: ["name"],
  },
  (row, { companies, ids }, { existing }) =>
    existing ? companies.patch(existing.id, row) : companies.insert({ id: ids.next("co"), ...row }),
);
```

- The same importer takes Excel, CSV and JSON: it looks at what the file holds, not at its name.
- `do: "read"` gives the `sheets` of a workbook. It reads the first one in sight; `sheet: "Clients"`, in
  `read` and in `start`, takes another.
- Rows that are refused come back as an Excel file, with the line and the reason of each one.
- An exporter writes Excel when it is asked for `format: "xlsx"`. Dates are dates, and a text is never a
  formula.

## In your own code

```ts
import { action, readSheet, writeSheet, z } from "@stackforge/sdk";

export const total = action(
  {
    name: "sales.total",
    description: "Adds up a price list, by month.",
    access: "write",
    input: z.object({ key: z.string() }),
  },
  async ({ key }, { files }) => {
    const months = new Map<string, number>();
    for await (const { line, cells } of readSheet((await files.stream(key))!)) {
      if (line === 1) continue;
      const [month, amount] = cells;
      months.set(String(month), (months.get(String(month)) ?? 0) + Number(amount));
    }
    const sheet = writeSheet({
      name: "Total",
      columns: ["Month", { title: "Amount", format: "#,##0.00 €" }],
      rows: [...months, ["Total", { formula: `SUM(B2:B${months.size + 1})` }]],
    });
    await files.put("total.xlsx", sheet);
  },
);
```

- `readSheet` gives each row that holds something, with its `line` in Excel. A cell is a text, a number, a
  boolean, a date in UTC or `null`; for a formula, its last result.
- `writeSheet` takes one sheet or a list of them. `rows` may be an async generator: nothing is held in
  memory, whatever their number.

## What is read

An `.xlsx` file of 20 MB at most; past that, save it as CSV (100 MB). An `.xls` file from before 2007 or a
file with a password is refused, with what to do. Hidden sheets are left out.
