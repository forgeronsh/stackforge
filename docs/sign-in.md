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

## Change, check, stop

| Command | What it does |
| ------- | ------------ |
| `stackforge sign-in` | Shows what is set, how many members used it, and why the last sign-in failed |
| `stackforge sign-in company …` | Run again with a new secret before the old one ends |
| `stackforge sign-in remove` | Stops it; the members stay, and are known again if you set it back |

The commands change the server of this folder (`.stackforge/serve`), another one with
`--state <folder>` (`/var/lib/stackforge` for `stackforge host`), or Forgeron Cloud with `--cloud`.
There, only the owner of the Organization runs them.

Stackforge keeps the client secret sealed in the Vault, and none of the tokens your service gives. A
session opened this way has `company` as its method.

If your service is on a private network, a server of your own reaches it once its host is in
`STACKFORGE_PRIVATE_HOSTS`. Forgeron Cloud needs a public address.
