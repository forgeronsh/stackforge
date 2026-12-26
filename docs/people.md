# Export or erase a person

Someone who leaves can ask for a copy of what an app holds about them, or that it be erased. Stackforge
does both, without any code of yours, once each table says which of its fields hold a person:

```ts
export const issues = table("issues", {
  row: Issue,
  people: { assigneeId: "mention", subscriberIds: "mention" },
});

export const favorites = table("favorites", {
  row: Favorite,
  people: { personId: "about" },
});
```

| Mark | When | In the copy | When the person is erased |
| ---- | ---- | ----------- | ------------------------- |
| `about` | The row is theirs: their file, their favorites | The whole row | The row is erased, with those that go with it |
| `mention` | The row only names them: the assignee of an issue | The id of the row | The row stays, and names `per_former`, a former member |

A field can hold one id, a list of ids, or an object with ids anywhere in it. Who created or deleted a
row is a mention that you do not declare. A field in `unique` cannot be a `mention`: two people erased
would become the same one.

The history of the table follows: what it says of an erased row goes, and the person is a former member in
the rest. Every person erased becomes the same `per_former`, so nobody can tell them apart. Give it a
name in your pages, such as “Former member”: the SDK exports it as `FORMER_MEMBER`.

## For a whole Organization

The owner of an Organization on Forgeron Cloud, for all its apps at once:

```bash
stackforge org export-person ada@acme.com --out ada.json
stackforge org erase-person ada@acme.com
```

`erase-person` first says what goes in each app. Add `--confirm ada@acme.com` to go on: the person is
signed out at once, each app erases them, then the Organization forgets who they are, with their phone,
teams, sessions, passkeys, connected accounts, secrets, notifications, devices, mail and push choices. On your own
server, the same with `stackforge host export-person` and `stackforge host erase-person`.

The trace of the text messages an app sent hides most of each number and names nobody: it is not in
the copy, and goes by itself after 35 days.

An app that is paused, that was removed and still waits, or that was built by an older Stackforge
cannot answer. The person then stays, signed out, until you settle it and run the command again; `--force` goes
on without that app. The only admin of an Organization cannot be erased: name another one first. Neither can
someone who is [held](holds.md).

## Test it

```ts
const app = testApp({ app: crm, definitions });
await app.people.plan("per_ada"); // what erasing would do, by table; nothing changes
await app.people.export("per_ada"); // { about: { favorites: [...] }, mentions: { issues: ["iss_1"] } }
await app.people.erase("per_ada");
```

The report counts the rows `deleted` and `replaced`. It lists in `kept` the rows about the person that could
not go, because a row such as an invoice still points at them: decide what to do with these yourself.

## Backups

Putting a backup back does not bring the person back, neither in the Organization nor in its apps: what
was [erased](erase-a-row.md) is applied to it before the apps open. For this, the id of the person is
kept, never their name or address.

## What stays

- What people typed: a name in a comment or a note is not found, only ids are.
- What the app copied elsewhere: files, `kv`, a mail that left, the input of a workflow.
- The runs and the mails an app keeps for a time in its logs, and the audit log, which says who did what by id.
- The Forgeron account they signed in with, if they have one: it is theirs, not the Organization's.
- The backups made before, until they are too old to be kept.
