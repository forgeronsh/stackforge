# tasks

The issue tracker of the catalog, in the spirit of Linear and made for every team of a company,
not only software ones. It grows module by module; this is what exists today.

| Module | What it holds |
| --- | --- |
| `teams` | teams and their members, the workflow statuses of each team (seven families: triage, backlog, unstarted, started, completed, canceled, duplicate), labels and label groups, settings (triage, cycles, estimates, auto close and archive) |
| `planning` | cycles of each team (1 to 8 weeks, cooldown, planned ahead, completed every hour with open issues rolled over), projects across teams with milestones, status updates and health, initiatives that gather projects |
| `views` | saved views (a filter with groups of conditions, and a display: list or board, grouping, order), personal or shared with a team or everyone; favorites in the order each person sets |
| `issues` | issues with keys like OPS-142 (a key is taken once; an old key still opens the issue after a move or a new team key), sub-issues, blocks/related/duplicate links, comments with replies and mentions, history, manual order, selection changes, archive and trash; triage (accept, decline with a reason, snooze, the queue); templates with sub-issues, recurring issues (every so many days, weeks, months or years), SLAs by priority and label with a warning before a breach, nightly auto close, auto archive and emptying of the trash; cycle and project progress; the Today page (my open issues by due date, what blocks them, what I wait on) |
| `inbox` | one line per person for what matters on the issues they follow: assigned, taken off, mentioned, commented, status changed, priority raised; read, clear, snooze |

Coming next: cycles, projects and initiatives, views, SLAs and recurring
issues.

Profiles: Viewer (read), Member (read, write, delete; the default), Admin (all, and creates
teams). A team's lead and the admins manage its workflow and settings; a private team is seen by
its members and the admins only.

Every migration adds and never removes: one file per step in `migrations/`, never changed once
merged, so an installed app updates itself without losing data.

Two views show Tasks in a conversation with an assistant (`modules/issues/ui/views/`): the card
`issue-card` (`{ key }`, shown by `forgeron_show`) and the panel `my-day` (opened by
`forgeron_open`). They use the same components and queries as the pages and work as the person.

Every declaration has its test next to it, on `testApp` (`test-app.ts` mounts the modules).

```sh
curl -X POST localhost:4400/api/teams.create -d '{"key":"OPS","name":"Operations"}'
curl 'localhost:4400/api/teams.get?input={"team":"OPS"}'
curl -X POST localhost:4400/api/issues.create -d '{"teamId":"<id>","title":"Printer jams","priority":1}'
curl 'localhost:4400/api/issues.get?input={"issue":"OPS-1"}'
```
