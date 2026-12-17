# hub

What a member of the Organization opens first, at `hub.<domain>`: the apps they may use, and
their account. An app like the others, with one profile (Member, read, given to everyone); it
holds no data of its own.

| Page | Path | What it shows |
| --- | --- | --- |
| Home | `/` | a greeting and the person's apps, each with its one line; a Blueprint scene when none is open to them |
| Account | `/account` | profile (name, address, teams) and open sessions, with a sign-out of each and of all the others |

Its data is the runtime's: `GET /_sf/launcher` (the Organization, the person, the apps where they
hold at least one access level) and `/_sf/account` (profile, sessions), answered by the front door
of the server with the person's session (crates/sf-serve/src/hub.rs). The same launcher is in the
shared bar that `mountPages` draws above every app's pages (`@stackforge/sdk/pages`, `Shell`).

On a server, run it under the label `hub` with the other apps. In `stackforge dev` there are no
members: the home page says so.
