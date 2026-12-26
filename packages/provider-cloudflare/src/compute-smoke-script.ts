/** The script that proves a box: it reads a table with pandas and leaves a workbook. */
export const SMOKE_SCRIPT = `import json
import pandas as pd

table = pd.read_csv("in.csv")
table.to_excel("out.xlsx", index=False)
json.dump({"total": int(table["amount"].sum())}, open("output.json", "w"))
`;
export const SMOKE_FILE = "month,amount\nmay,40\njune,2\n";
export const SMOKE_TOTAL = 42;
