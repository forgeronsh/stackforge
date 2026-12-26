# Sign in with your company's accounts

Members sign in with the account they already have at work: Microsoft Entra, Google Workspace, Okta,
Keycloak, or any service that speaks OpenID Connect. Make it [the only way in](#make-it-the-only-way-in),
and someone whose account is closed there cannot sign in here again.

It works the same on Forgeron Cloud and on your own server. `stackforge dev` signs nobody in.

## Set it up

1. Ask for the redirect address:

   ```bash
   stackforge sign-in --cloud
   ```

   On your own server it is `https://sign-in.<your domain>/company/callback`.

2. Declare a web application at your service with that redirect address. It gives you a client id
   and a client secret.

3. Give them to Stackforge, the secret on stdin:

   ```bash
   printf %s "$SECRET" | stackforge sign-in company \
     https://login.microsoftonline.com/<tenant id>/v2.0 --client-id <client id> --cloud
   ```

The command asks the service how it signs people in, so a wrong address is refused here. The sign-in
page then shows "Continue with Microsoft".

| Service | Issuer |
| ------- | ------ |
| Microsoft Entra | `https://login.microsoftonline.com/<tenant id>/v2.0` |
| Google Workspace | `https://accounts.google.com`, with `--domain example.com` |
| Okta | `https://example.okta.com` |
| Your own | The `issuer` of its `/.well-known/openid-configuration` |

`--name Acme` changes the text of the button.

## Who gets in

An account of your company opens nothing by itself. Its person has to be a member, or be invited.

- **The first time**, the account is matched with the member, or the invitation, that has the same
  address. The address has to be proven by your service: `email_verified`, or the sign-in name at
  Microsoft. `--not-by-address` turns this off, and only the link of an invitation brings an account
  in.
- **After that**, the member is known by the account's own id. Someone who changes address stays the
  same member, and nobody becomes them by taking their old address.

## Make it the only way in

```bash
stackforge sign-in require on --cloud
```

Codes by mail and passkeys then stop for everyone but the members of the Admins team, who keep a way
in if your service is down: a passkey on Forgeron Cloud, a code by mail on your own server. An
invitation is accepted with the company's account. Sessions already open go on until they end.

`require off` brings the other ways back. The command does not need you to be signed in to the
Organization, so nobody can lock themselves out.

## Let your directory add and remove members

Microsoft Entra, Okta and others can keep the members for you (SCIM 2.0): someone hired is a member
before they come, someone who leaves is signed out and turned off, and your groups are teams here.

```bash
stackforge sign-in directory --cloud
```

It gives an address and a token, shown once. Give both to your directory: "Tenant URL" and "Secret
token" at Microsoft (a non-gallery enterprise application, under Provisioning), "SCIM connector base
URL" and the "HTTP Header" authorization at Okta.

| In your directory | Here |
| ----------------- | ---- |
| A person is assigned | A member. Someone who has the same address already is that member, and an invitation that waits is taken up with its teams |
| Their name or address changes | The same member changes |
| They are disabled, unassigned or deleted | They are turned off and their sessions end. What they made stays |
| A group is assigned | A team of that name, with its members. A team that has the name already is that team |
| The group is deleted | The team goes, with its access to the apps |

- **Admins and Developers** stay yours: a directory never changes these two teams, and never turns off
  the last active Admin.
- **With the company sign-in**, the id your directory gives a person (`externalId`) also tells who they
  are when they first sign in, whatever their address. At Microsoft, map `externalId` to `objectId`:
  the mapping you find there sends the mail nickname. Until then, the address is what matches them.
- **A new token**: run the command again. The one before works until the new one is used.
- `stackforge sign-in directory off` ends it. The members and the teams stay as they are.

Only names, addresses and ids are kept: a password, a department or a manager that a directory sends
is passed over.

## Let Claude in without asking each member

Someone who connects Claude to the MCP address of your Organization (`<its address>/mcp`) agrees on a page first.
Your company can agree for them: its service then says which assistant may act for whom, and Claude
connects by itself.

```bash
stackforge sign-in assistants on --cloud
```

It shows the two addresses to give your service: the `issuer` and the `resource`. Then:

1. **At your service**, approve the assistant for this Organization. It has to issue ID-JAG tokens
   (Okta calls this Cross App Access), from the issuer you set for the sign-in.
2. **In Claude**, on a Team or Enterprise plan, an admin turns on Enterprise Managed Auth and adds
   the MCP address.

- **Who gets in** is who signs in: a member whose account is known here, from a sign-in, from your
  directory, or by an address your service says it proved. Claude sees and does what they can.
- **How long**: one hour at a time, then your service is asked again. Someone it stops approving is
  out within the hour; someone turned off here is out at once.
- **A member** finds it among their connections. If they end it, it comes back as long as your
  service approves it.
- `stackforge sign-in assistants off` ends every connection made this way. The page where each member
  agrees works in both cases.

An approval opens one connection, once, for this Organization alone. Assistants prove who they are to
your service, not here: Claude has no secret with your Organization.

## Change, check, stop

| Command | What it does |
| ------- | ------------ |
| `stackforge sign-in` | Shows what is set, how many members used it, and why the last sign-in failed |
| `stackforge sign-in company …` | Run again with a new secret before the old one ends |
| `stackforge sign-in assistants on` | Lets in the assistants your company approves; `off` ends it |
| `stackforge sign-in directory` | Gives your directory a new token; `off` ends it |
| `stackforge sign-in remove` | Stops it; the members stay, and are known again if you set it back |

The commands change the server of this folder (`.stackforge/serve`), another one with
`--state <folder>` (`/var/lib/stackforge` for `stackforge host`), or Forgeron Cloud with `--cloud`.
There, only the owner of the Organization runs them.

Stackforge keeps the client secret sealed in the Vault, and none of the tokens your service gives. A
session opened this way has `company` as its method.

If your service is on a private network, a server of your own reaches it once its host is in
`STACKFORGE_PRIVATE_HOSTS`. Forgeron Cloud needs a public address.
