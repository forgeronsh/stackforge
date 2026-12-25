# notes

The reference app of the catalog: small, but written the way a real Stackforge app is. Members
write notes, tag them, share them with the team or keep them private, pin them, and send them to
a trash that empties itself after 30 days. `stackforge create my-notes --template notes` starts a
project from it, and the end-to-end test of the CLI (`crates/sf-cli/tests/notes_local.rs`) runs it.

| Part | Where | What it shows |
| --- | --- | --- |
| The app | `app.ts` | profiles Reader, Writer, Manager; `mcp.expose` and `jobs.background` with their why |
| Entity | `domain/entities/note.entity.ts` | the rules of a note: edit, pin, trash, restore, expire |
| Value object | `domain/value-objects/tag.vo.ts` | a checked, lower case tag |
| Policy | `policies/note.policy.ts` | a private note is read by its author only; the author or a manager changes it |
| Table | `data/tables/notes.table.ts` | the row is the entity; `migrations/` is checked against it |
| Actions | `actions/` | create, edit, pin, trash, restore, delete (level delete, trash first, audit record) |
| Queries | `queries/` | list (pinned first, tag, words, trash), get, tags with counts |
| Events | `events/` | note.created, note.trashed |
| Job | `triggers/empty-trash.trigger.ts` | a nightly cron whose deletions are durable steps |

Every declaration has its test next to it, on `testApp` (`test-app.ts` mounts the module).

In dev (`stackforge dev`):

```sh
curl -X POST localhost:4400/api/notes.create -d '{"title":"Weekly meeting","tags":["team"]}'
curl 'localhost:4400/api/notes.list?input={"tag":"team"}'
```

Pages come with the pages of the SDK (mission P2-04), in the Trame style of `forgeronsh/ui`.
