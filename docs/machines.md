# Machines

A machine is a program that calls your apps: a nightly export, a CI job, another product. It has an
account of its own, not a person's. It does only what you give it, app by app, and it stays when the
person who made it leaves.

```bash
stackforge machines create nightly notes=read tasks=read,write --cloud
```

This prints a key, once. Keep it in the secrets of the program, which sends it with each call:

```bash
curl https://notes-acme.forgeron.run/api/notes.list \
  -H "authorization: Bearer $NOTES_KEY" \
  -H "content-type: application/json" \
  -d '{"limit": 10}'
```

The answer is `{ "ok": true, "result": … }`, or `{ "ok": false, "error": { "code", "message" } }`.
A machine calls the actions and queries (`/api/<name>`) and the [routes](routes.md) of an app, at the
app's own address. Pages, `/mcp` and `/cli` are for people.

## A client in your language

Every app describes its API in [OpenAPI](https://spec.openapis.org/oas/v3.1.1.html) 3.1, at
`/api/openapi.json`. There is nothing to write: names, inputs, answers and errors come from the
actions and queries. A program sees the calls its levels allow, and so does a member.

```bash
curl https://notes-acme.forgeron.run/api/openapi.json \
  -H "authorization: Bearer $NOTES_KEY" -o notes.json
bunx openapi-typescript notes.json -o notes.d.ts --default-non-nullable=false
```

- Any generator that reads 3.1 works. The option above is for `openapi-typescript`, which otherwise
  asks for the fields that have a default.
- The document names no server: give the address of the app to the client.
- An answer may hold more fields after an update of the app. A client ignores those it does not know.
- An action with `interfaces: ["web"]` is left out.
- While you write the app, `stackforge dev` serves the same document, with no key.

## Send a call again without doing it twice

A program that got no answer does not know whether its action was done. It gives the call a key of its
own, and sends the same one again:

```bash
curl https://notes-acme.forgeron.run/api/notes.add \
  -H "authorization: Bearer $NOTES_KEY" \
  -H "idempotency-key: export-2027-01-01-line-42" \
  -H "content-type: application/json" \
  -d '{"title": "Roof"}'
```

The action runs once. For a day, the same key gives the first answer, with the header
`idempotent-replayed: true`.

- There is nothing to write in the app: every action takes a key, 1 to 255 characters, a UUID for
  example. A key belongs to one caller and one action.
- The answer is saved together with the rows of the action, or neither is. An action that fails was
  not done: the same key runs it again.
- While the first call goes on, the second gets a 409 with `retryAfter`. The same key with another
  input is a 409 too.
- Mails, events and jobs leave with the rows, so once too. A call to another service leaves at once:
  if the action fails after it, the next try calls again, unless you give that service a key of its
  own.
- An answer kept this way holds 1 MiB at most, and an app without a database keeps none.

## Without a key

A key can leak, and somebody has to replace it. Where the program runs on a service that signs what
it runs, as GitHub Actions does, the machine trusts that service instead, and there is nothing to
keep:

```bash
stackforge machines create ci notes=write --github acme/site --branch main --cloud
```

The workflows of the branch `main` of `acme/site` are now this machine. Without `--branch`, every
branch is, so anyone who can push to the repository; `--environment production` asks for the jobs of
that environment. In the workflow:

```yaml
permissions:
  id-token: write
env:
  ORG: https://acme.forgeron.run
steps:
  - run: |
      proof=$(curl -sSf "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=$ORG" \
        -H "authorization: Bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" | jq -r .value)
      key=$(curl -sS "$ORG/machines/token" -d client_id=ci -d client_assertion="$proof" | jq -r .access_token)
      echo "::add-mask::$key"
      curl -sSf https://notes-acme.forgeron.run/api/notes.add \
        -H "authorization: Bearer $key" -H "content-type: application/json" -d '{"title": "Released"}'
```

GitHub signs a token that says what runs, and the Organization gives a key of one hour for it. On
your own server, `ORG` is the sign-in address, `https://sign-in.<your domain>`.

Any service that speaks OpenID Connect works the same way: GitLab, Microsoft Entra, Google Cloud,
Kubernetes. Say what its tokens carry, word for word:

```bash
stackforge machines trust ci --issuer https://gitlab.com \
  --claim project_path=acme/site --claim ref=main --claim ref_type=branch
stackforge machines trust sync --issuer https://login.microsoftonline.com/<tenant>/v2.0 \
  --claim oid=<object id of the application> --audience <client id>
```

- A token is taken when every claim given is in it, and when it is made for the address of the
  Organization, or for `--audience`.
- Name what is yours alone. A service that many companies share signs for all of them: a `ref` or a
  `ref_type` alone would let in any project of GitLab.
- A repository or a project is known by its name the first time, then by its id: whoever takes the
  name once you leave it gets nothing.
- Microsoft signs a token of version 1.0 as `https://sts.windows.net/<tenant>/`: that is then the
  issuer.
- `/machines/token` is the `client_credentials` grant of OAuth 2.0 with a signed assertion
  ([RFC 7523](https://www.rfc-editor.org/rfc/rfc7523)), for a library that knows it. A refusal says
  which claim differs.
- `stackforge machines` lists what a machine trusts, and its last use. `end-trust ci trs_…` ends it
  at once, with the keys given for it, and so does `stop`.

## Give, stop, replace

| Command | What it does |
| ------- | ------------ |
| `stackforge machines` | Lists them, with the last use of each key |
| `stackforge machines access nightly notes=read,write` | Changes one app; `notes=` takes it back |
| `stackforge machines stop nightly` | Refuses it at once, everywhere; `start` lets it in again |
| `stackforge machines add-key nightly --days 90` | Makes a second key, to replace the first without a cut |
| `stackforge machines end-key nightly key_…` | Ends one key at once |
| `stackforge machines remove nightly` | Removes it and its keys |

The commands change the server of this folder (`.stackforge/serve`), another one with
`--state <folder>` (`/var/lib/stackforge` for `stackforge host`), or Forgeron Cloud with `--cloud`.
There, only the owner of the Organization runs them.

A key works for a year unless you say otherwise, three at most. Stackforge keeps only a fingerprint
of it. Every key starts with `sfk_`, so that a scanner of secrets finds one left in a repository. A
backup brings no key back, and nothing that a machine trusts.

## In the code

An action answers a machine that has its `access` level, with nothing to add. `ctx.caller` says who
calls:

```ts
export const add = action(
  { name: "notes.add", description: "Adds a note.", access: "write", input },
  (note, { notes, caller }) => {
    const source = caller.kind === "machine" ? "import" : "typed";
    return notes.insert({ ...note, source });
  },
);
```

- Rows it writes carry its id (`mch_…`) in `createdBy`, and the audit log names it.
- `ctx.person` is a person. Reading it when a machine calls refuses the call, and so does a
  [right](rights.md) on rows or a rule of a `policy()` that reads `person`. Read `caller` where
  both may call.
- What acts on a person's behalf (their secrets, bridges to other apps, approvals) is refused to a
  machine.

## Try it

In tests, `t.machine({ levels: ["read"] })`: see [Test an app](testing.md#machines). On your
computer, `stackforge dev --as machine:read,write` runs every request as a machine, with no key.
