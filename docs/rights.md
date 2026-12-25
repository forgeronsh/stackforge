# Rights on rows and fields

An access level says what a person may do in the app. The rights of a table say on which rows, and
which fields of them: a salary that only HR and the manager read, a team that only its members see.

They come after the options of the table, as code:

```ts
import { one, table } from "@stackforge/sdk";

export const employees = table(
  "employees",
  { row: Employee, relations: { manager: one("employees", { by: "managerId" }) } },
  {
    read: () => true,
    write: ({ person }) => person.has("hr") || { manager: { personId: person.id } },
    delete: ({ person }) => person.has("hr"),
    fields: {
      salary: {
        read: ({ person }) =>
          person.has("hr") || {
            OR: [{ personId: person.id }, { manager: { personId: person.id } }],
          },
        write: ({ person }) => person.has("hr"),
      },
    },
  },
);
```

A right gives `true` (every row), `false` (none) or a filter, written as in any `where`. The framework
applies it to every read and write that code makes for a person, so an action, a page or Claude that
forgets to filter shows nothing more.

- **`read`**: a row that is not read is as if it did not exist, in a list, a count, a sum, a search or
  the relation of another row. `get` answers `NOT_FOUND`.
- **`write`**: which rows are changed, among those read. By default, all of them. The row must still
  answer once it is changed. A refused change is `FORBIDDEN`, and nothing of it is kept.
- **`insert`** and **`delete`**: by default, the same as `write`.
- **`fields`**: a field with its own rights is nullable, and null is what the others find in the row, a
  filter, a sort or a sum. Saving a row whole keeps the value that the person did not see.

`updateMany` and `deleteMany` refuse the whole change when one of the rows is not theirs to change.

To hide a button, or to tell "not yours to read" from "empty", ask what the person may do:

```ts
const rights = await employees.rights(rows.map((row) => row.id));
// { emp_1: { write: true, delete: false, fields: { salary: { read: true, write: false } } } }
```

## What to know

- A job, a schedule or a webhook has no person: it reads and writes everything. A workflow that a
  person started runs with that person's rights.
- The filter of a right sees every row, whatever the rights of the tables it goes through. It does not
  take custom fields.
- Raw SQL (`db`) does not reach a table that has rights.
- Rights stop at the table: a file that a guarded field points at, the payload of an event or a value
  that an action copies elsewhere are not covered.
- Deleting a row deletes what follows it (`onDelete`), whatever the rights on those rows, and a row
  that something still points at says so, even when the person does not read what does.
- Writing under an id that is taken is refused, even when the person does not read that row: it tells
  that the id exists, nothing more.
- The past of a row (`history`) follows the rights it has now.
- A row may point at one the person does not read: loaded with `with`, it is null.

## Tests

`testApp` runs the app as anyone: `app.as({ id: "per_ana", levels: ["read"] })`. `seed` and `rows` go
around the rights.
