# Keep rows for a time only

Some rows must not be kept for ever: a candidate who was not hired, an employee who left. Say how long in
the table, and Stackforge erases them:

```ts
export const employees = table("employees", {
  row: Employee, // leftAt: z.iso.date().nullable()
  retain: { days: 5 * 365, after: "leftAt" },
});
```

The days are counted from a date of the row: `z.date()`, `z.iso.date()`, `z.iso.datetime()`, or `updatedAt`.
Without `after`, it is `createdAt`. A row where the date is null stays.

Each night, the rows whose time is over are [erased for real](erase-a-row.md): trash and history included,
with the rows that point at them with `onDelete: "cascade"`. A row that another one still points at stays
until it no longer does, and so does one that an admin [holds](holds.md). Files, `kv` and mails are not erased with a row.

## The admin decides

You propose a time, and the Organization, which answers for the data, may choose another one:

```bash
stackforge org retention acme.people                                  # what applies to each table
stackforge org retention acme.people --table employees --days 730
stackforge org retention acme.people --table employees --forever      # never erase for age
stackforge org retention acme.people --table employees --declared     # what the app asks for again
```

When rows are already older than the new time, the command says how many and asks for `--confirm employees`.
On your own server, use `stackforge host retention`. A later version of the app does not change what an admin
chose, unless it counts from another date, and neither does a backup put back.

## The audit log

What the apps were allowed or refused, and who asked, is kept without end, unless the owner decides
otherwise:

```bash
stackforge org audit-retention                # how long it is kept
stackforge org audit-retention --days 365     # 30 at least
stackforge org audit-retention --forever
```

On your own server, use `stackforge host audit-retention`. Each night, the older events of every
app go, and an `audit.cut` event says where the log starts since, so that `stackforge
audit verify` still tells whether anything else was taken away. While anything is [held](holds.md), none goes.

## A new version that keeps rows a shorter time

An update never empties a table by surprise. When a new `retain`, or a shorter one, would erase rows at once,
what applied before goes on, the app logs a warning each night, and `retention` says how many rows wait for an
admin to agree with `--declared`. A time that erases nothing at once applies by itself.

## Test it

```ts
const app = testApp({ app: people, definitions });
app.clock.jump("1900 days");
await app.nightly();
app.retention.list(); // [{ table: "employees", after: "leftAt", declared: 1825, days: 1825, ... }]
app.retention.set("employees", 730); // as an admin does
```

How long to keep what is a question of law as much as of code: ask whoever answers for it in your
Organization.
