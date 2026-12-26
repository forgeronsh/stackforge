# Heavy work

`compute()` runs a Python script apart from the app: a forecast over a year of sales, a file too big
for an action. The script gets files and an input, and leaves files and an output. It has no
Internet, no secret and no access to the app's data: only what the workflow gives it.

It runs on Forgeron Cloud, on [your own server](self-host.md#heavy-work) and in `stackforge dev`.

## Write it

```ts
// modules/sales/computes/forecast.compute.ts
import { compute, z } from "@stackforge/sdk";

export const forecast = compute({
  name: "sales.forecast",
  tools: "python",
  script: "compute/forecast.py",
  size: "medium",
  timeout: "30m",
  input: z.object({ month: z.string() }),
  output: z.object({ total: z.number() }),
  files: ({ month }) => ({ "sales.csv": `sales/${month}.csv` }),
  outputs: ["next.csv"],
});
```

```python
# compute/forecast.py
import json
import pandas as pd

sales = pd.read_csv("sales.csv")
sales["next"] = sales["amount"].rolling(3, min_periods=1).mean()
sales.to_csv("next.csv", index=False)
json.dump({"total": float(sales["next"].sum())}, open("output.json", "w"))
```

- The script starts in a folder that holds `input.json` and the files of `files` (name in the folder,
  key in the app's files). It writes `output.json`, and every file that `outputs` names.
- `python` comes with numpy, pandas and openpyxl. A script cannot install anything else.
- `timeout` goes up to six hours, and up to one hour on Forgeron Cloud, where an app has one hour of
  computes a day in all. An app that asks for more there is not installed, and a compute past the hour of the
  day waits for its turn.

| `size`   | Processors | Memory |
| -------- | ---------- | ------ |
| `small`  | ½          | 4 GB   |
| `medium` | 2          | 8 GB   |
| `large`  | 4          | 12 GB  |

## Ask for it

A compute is a step of a workflow, which waits for it without keeping the app awake:

```ts
const { output, files } = await step.compute("forecast", forecast, { month }, {
  save: { "next.csv": `forecasts/${month}.csv` },
});
```

- `save` says where the files are kept. They are kept together, once the script ended well.
- A script that fails, takes too long or too much memory fails the step, with the end of what it wrote.
  It is not tried again: it would fail the same way. A machine that fails is: the script starts again
  from the beginning.
- Cancelling the run stops the script.

An app that has a compute asks for the permission `compute.run`, which an admin approves.

## Test it

In `testApp`, a function stands for the script, so a test needs neither Python nor Docker:

```ts
const app = await testApp({
  compute: {
    "sales.forecast": ({ month }, files) => ({
      output: { total: 42 },
      files: { "next.csv": "amount,next\n" },
    }),
  },
});
```

A function that throws is a script that fails.

`stackforge dev` runs the real script with the Docker of your machine. The first time, it builds the
box of the tools, which takes a few minutes and needs the Internet.
