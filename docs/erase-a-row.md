# Erase a row for real

`delete` can be undone. The row waits in the trash if its table has one, its values stay in the history
if its table keeps one, and restoring a backup brings it back. That is what you want after a mistake, not
when somebody asks that what you hold about them be erased. For that, use `erase`:

```ts
await customers.erase("cus_1");
```

The row leaves the table or its trash, with the rows that point at it with `onDelete: "cascade"` and what
the history says of all these. A row deleted before is erased from what is left of it. When another row,
such as an invoice, still points at one of them, nothing is erased and the answer is `CONFLICT`. In a table
with `rights`, whoever may delete a row may erase it.

`ctx.guests.remove(id)` erases in the same way the rows of a guest, and the guest.

## Backups

The app's database keeps a list of what was erased: the table, the id and the date, never the values. The
host reads it when it puts an older copy back, and erases these rows again before the app opens: with a
backup, on Forgeron Cloud and on your own server, and with the version before of an app. A row of the backup
that still points at an erased one lets go of it, or goes with it when it cannot be without.

An `id` should say nothing about a person, as the list keeps it: `ids.next("cus")`, not an address.

## What stays

- The backups made before still hold the row until they are too old to be kept.
- What the app copied elsewhere: files, `kv`, a mail that left, the input of a workflow, a value written
  in another row, a file given to an import.
- The audit log says that an action ran and on which id, not what the row held.
- On another server than the one it was made on, a backup knows only what was erased before it was made.
