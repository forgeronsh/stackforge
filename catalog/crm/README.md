# crm

The customer relations app of the catalog: who the company sells to, what it is selling them, and
what to do next.

| Module | What it holds |
| --- | --- |
| `pipeline` | the stages of a deal (odds, days before a deal counts as not moving, won and lost), the settings (currency, reasons of loss, who may change deals, where answers to emails go when it is not the CRM) and the target of each quarter |
| `records` | companies, people and deals, the next steps, the activity (notes, calls, meetings, emails sent from a record and the answers to them, received at `sales`), the issues of Tasks created from a record (through the bridges of Tasks, hidden without it), the fields each Organization adds, the import and the export of companies, the trash; the Today page and the reports |
| `lists` | lists of companies with steps of their own (renewals, a fair to prepare) and the saved views of the deals, the companies and the people |

Profiles: Viewer (read), Member (read and write; the default), Manager (also the pipeline, the
fields and the settings) and Admin. The settings say whether everyone or only its owner changes a
deal, and whether everyone or only managers delete, import and export.

A new CRM works without any setup: its default stages live in the code and are written down at the
first change.

Every declaration has its test next to it, on `testApp` (`test-app.ts` mounts the modules).

```sh
stackforge dev      # run it here
stackforge build    # make its bundle
```
