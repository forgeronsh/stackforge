# tasks

The issue tracker of the catalog, in the spirit of Linear and made for every team of a company,
not only software ones. It grows module by module; this is what exists today.

| Module | What it holds |
| --- | --- |
| `teams` | teams and their members, the workflow statuses of each team (seven families: triage, backlog, unstarted, started, completed, canceled, duplicate), labels and label groups, settings (triage, cycles, estimates, auto close and archive) |
| `issues` | issues with keys like OPS-142 (a key is taken once; an old key still opens the issue after a move or a new team key), sub-issues, blocks/related/duplicate links, comments with replies and mentions, history, manual order, selection changes, archive and trash; triage (accept, decline with a reason, snooze, the queue) |
| `inbox` | one line per person for what matters on the issues they follow: assigned, taken off, mentioned, commented, status changed, priority raised; read, clear, snooze |

Coming next: cycles, projects and initiatives, views, SLAs and recurring
issues.

Profiles: Viewer (read), Member (read, write, delete; the default), Admin (all, and creates
teams). A team's lead and the admins manage its workflow and settings; a private team is seen by
its members and the admins only.

Every migration adds and never removes: one file per step in `migrations/`, never changed once
merged, so an installed app updates itself without losing data.

Every declaration has its test next to it, on `testApp` (`test-app.ts` mounts the modules).

```sh
curl -X POST localhost:4400/api/teams.create -d '{"key":"OPS","name":"Operations"}'
curl 'localhost:4400/api/teams.get?input={"team":"OPS"}'
curl -X POST localhost:4400/api/issues.create -d '{"teamId":"<id>","title":"Printer jams","priority":1}'
curl 'localhost:4400/api/issues.get?input={"issue":"OPS-1"}'
```
