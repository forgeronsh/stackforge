# hub

What a member of the Organization opens first, at `hub.<domain>`: the apps they may use, and
their account. An app like the others, with one profile (Member, read, given to everyone); it
holds no data of its own.

| Page | Path | What it shows |
| --- | --- | --- |
| Home | `/` | a greeting, the person's apps as tiles, and the approvals that wait for them in all their apps (approve with an undo, sign with a passkey when the app asks for it, or decline with a word) |
| All apps | `/apps` | every app with its one line, a search, and the way to the Marketplace |
| Notifications | `/notifications` | what happened in the person's apps, the list behind the bell of every app |
| Profile | `/account` | name, address, teams, and the theme |
| Sessions | `/account/sessions` | where the person is signed in, with a sign-out of each and of all the others |
| Claude | `/account/claude` | the Organization's MCP address, on a server that has one |
| Keys | `/account/keys` | the secrets some apps ask each person for (the Vault) |

Its data is the runtime's: `GET /_sf/launcher` (the Organization, the person, the apps where they
hold at least one access level), `/_sf/account` (profile, sessions, keys), `/_sf/notifications` and `/_sf/waiting`,
answered by the front door of the server with the person's session (crates/sf-serve/src/hub.rs).
The switcher, the bell and the account menu are those of every app: `@stackforge/ui/frame`.

On a server, run it under the label `hub` with the other apps. In `stackforge dev` there are no
members: the home page says so.
