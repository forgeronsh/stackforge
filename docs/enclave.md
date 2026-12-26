# Keep a field closed

A bank account, a social security number, a salary: some fields must not be readable by whoever opens a
list, a log or a backup. Declare them with `sealed()`, and the runtime closes their value with a key
that the app never has:

```ts
export const employees = table("employees", {
  row: z.object({
    id: z.string(),
    name: z.string(),
    iban: sealed(z.string(), { show: "last4" }).nullable(),
  }),
});
```

`app.ts` asks for them, and says why to whoever decides:

```ts
data: [
  { domain: "acme.payroll", mode: "write", fields: ["employees.iban"], why: "Pays the salaries." },
],
```

The row then holds `{ masked: "•••• 4521", sealed: "sfe1.…" }`, and so do its history, its exports and
its backups. Show `masked`; without `show`, or for a value of fewer than 8 characters, it is `••••`. A
sealed field cannot be searched, nor be in `people`.

## Close and open

```ts
// In an action, for a person who is signed in.
await ctx.employees.insert({ id, name, ...(await ctx.enclave.seal(employees, { iban })) });

const { iban } = await ctx.enclave.open(employees, id, ["iban"], { why: "Pays the salary of June" });
```

- Rows are opened one by one, by somebody whose [rights](rights.md) show them the row. A job, a machine, a
  guest and a visitor open nothing.
- The audit log keeps who opened which field of which row, when and why, never the value.
- After it, the same call sends nothing out: no mail, no message, no notification on a device, no request, no AI. It gets a
  `FORBIDDEN`. Give the person what they asked for, and send what must leave from another call.
- A row must be saved before it is opened.

## An owner agrees first

An app is installed with its fields closed. The owner of the Organization reads what it asks for, and
agrees, with the passkey of their Forgeron account on the page that the command opens:

```bash
stackforge org agreements
stackforge org agree acme.people --domain acme.payroll --days 365 --per-day 50
stackforge org end-agreement acme.people --domain acme.payroll
```

The history of the app keeps the terms and their signature. Ending an agreement needs no passkey. On your own
server, use `stackforge host agreements`, `agree` and `end-agreement`, with no passkey. Without `--days` it lasts
until you end it; `--per-day` says how many times a day fields may be opened, by everybody together. An
end counts at once: what is stored stays, closed. When a new version asks for more fields, those wait
for another `agree`. A backup put back does not bring back an agreement that ended.

## What it does not do

- The app sees the value it opened: `why` and the limits hold back a mistake or a curious colleague, not an
  app written to mislead. Install only apps you trust. What an app writes elsewhere of an opened value, in
  another field, an event or a job, is not closed.
- The key is kept by the runtime, not by a separate machine. On Forgeron Cloud, it comes from a
  secret of Forgeron. On your own server, it comes from the key of the Vault: lose that key, and
  nobody opens the fields again. Whoever runs the server can read both.
- An assistant that calls your action over MCP reads what it returns, as the person would. Keep `mcp` out of the
  `interfaces` of an action that opens a field, unless that is what you want.
- `masked` is not closed: `last4` shows the last four characters to everyone who sees the row.

## Test it

In `stackforge dev` and `testApp`, all that `app.ts` asks for is agreed. Say otherwise to test a refusal:

```ts
const app = testApp({ app: people, definitions, agreements: [] });
await expect(app.run(openIban, { id: "emp_1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
```
