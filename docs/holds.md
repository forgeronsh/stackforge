# Hold what must not be erased

A dispute, an audit, a request from a court: some data must stay until it is settled. The owner of an
Organization holds a person, or one row, and nothing erases it meanwhile:

```bash
stackforge org hold ada@acme.com --why "Dispute 2026-14"
stackforge org hold --app acme.people --row leaves/lv_12 --why "Audit of the leaves"
stackforge org holds                          # what is held, since when, and why
stackforge org end-hold ada@acme.com
```

On your own server, the same with `stackforge host hold`, `holds` and `end-hold`.

- **A person**: every row that names them stays, in every app, those installed later included. A row they
  only wrote (`createdBy`) is not one. They cannot be [erased](people.md).
- **A row**: it stays, with what the history says of it.

While the hold lasts, the [time a table keeps its rows](retention.md), the nightly emptying of the trash and
the history skip what is held. The audit log stays whole. An action that erases a held row gets a `CONFLICT`. An app
[removed](remove-an-app.md) whose data is held waits past its time, and an Organization that holds something
cannot be deleted. When the hold ends, all goes on as before: what was due goes the next night.

## What a hold does not do

- It does not freeze a row: an action may still change it or put it in the trash. A table with a history
  keeps what it was.
- A backup put back does not end a hold, but the rows are those of the backup: what was written since is
  gone, held or not.
- Files, `kv` and mails are not held.

## Test it

```ts
const release = app.hold({ table: "leaves", id: "lv_12" }); // or { person: "per_ada" }
await expect(app.run(eraseLeave, { id: "lv_12" })).rejects.toMatchObject({ code: "CONFLICT" });
release();
```
