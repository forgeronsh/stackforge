# Requests

Ask for something, see who approves it while you write, and know where it stands. A base app of the
catalog (`forgeron.requests`).

- `shared/flow/` is the engine, without I/O: `flowOf(rules, after, facts, approvers)` gives the
  steps of a request. The form ("Who approves"), the editor of a type ("Try it") and a request that
  was sent all use it. `form.ts` reads the answers, `defaults.ts` holds the types an Organization
  starts with.
- `modules/types/`: the request types an admin changes, and who stands behind each role (Settings).
  Direction answers when a role has nobody; nobody answers their own request. The manager is the one
  People gives (`bridges/people.consume.ts`), else the one of the team in Settings.
- `modules/requests/`: the requests, their comments, and the workflow `approval`: one approval per
  person or group asked, one reminder when a step is late.

A request keeps the questions and the rules it was sent with. Sent back for a change, its run stops
and a new one starts when it is sent again: if an answer of the form changed, everyone is asked again.

The answers are held by the host (`step.approval`); the request shows them. `requests.decide` and
`requests.sendBack` are not offered to assistants: a person decides.

Not here yet, because the framework does not have them: an answer signed with a passkey, handing a
decision over, and the absence of an approver.
