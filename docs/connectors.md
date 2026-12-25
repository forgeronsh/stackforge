# Connectors

A connector is a service your app calls without ever seeing the key: an API whose address and key your
Organization chooses (`http`), or an account at Google, Microsoft or another service (`google`,
`microsoft`, `oauth2`). The app names it, and someone connects it.

## An API and its key

```ts
export default app({
  id: "moreau.crm",
  name: "CRM",
  permissions: { "connectors.use": { level: "sensitive", why: "Reads the orders of the ERP." } },
  connectors: { erp: { type: "http", mode: "application", why: "Reads the open orders." } },
});
```

```ts
const response = await ctx.connectors.erp.fetch("/orders?open=1");
await ctx.connectors.erp.fetch("/orders", { json: { sku: "A1" } });
const { connected } = await ctx.connectors.erp.status();
```

- **Path**: it starts at the address the administrator gave, and never leaves it. The host adds the key.
- **Not connected**: `fetch` throws `NOT_CONNECTED`. Ask `status()` first to show something else.
- **Address**: `https` with a public name. A server of your own can open some internal ones, see
  [Host your apps on your own server](self-host.md#what-an-app-can-reach).
- **Key**: none, a bearer token, a name and a password, or a header of its own.

## An account at Google, Microsoft or elsewhere

```ts
connectors: {
  agenda: {
    type: "google",
    mode: "delegated",
    scopes: ["https://www.googleapis.com/auth/calendar.events"],
    why: "Books the visits in your calendar.",
  },
},
```

```ts
const { connected, account, connectUrl } = await ctx.connectors.agenda.status();
if (!connected) return { connectUrl }; // a link for the person: <a href={connectUrl}>
await ctx.connectors.agenda.fetch("/calendar/v3/calendars/primary/events");
```

- **`mode`**: with `delegated`, each person connects an account of their own and the app acts as them. With
  `application`, an administrator connects one account for the whole app.
- **Connecting**: `connectUrl` leads to the service, then back to the app. Add `?return=/visits` to
  choose the page. A person takes their account back on their account page.
- **Address**: a path starts at `https://www.googleapis.com` or `https://graph.microsoft.com/v1.0`. For
  another host of Google, write it whole: `fetch("https://gmail.googleapis.com/gmail/v1/...")`.
- **Renewal**: the host does it. When the service took the access back, the account is no longer
  connected: `fetch` throws `NOT_CONNECTED`, and `status()` says so.
- **Without a person** (a job, a schedule), a `delegated` connector always fails: use
  `application`.
- **`oauth2`**: any service with OAuth 2.0 and a code. The administrator gives its addresses.

An administrator first registers the Organization at the service: once for Google and once for
Microsoft, for every app. The return address to register is the one Administration gives
(`admin.oauth.list`).

## In `stackforge dev`

`.env.local` holds the connection, for the connector `erp`:

```sh
CONNECTOR_ERP_URL=https://erp.example.com/api
CONNECTOR_ERP_TOKEN=...
# or CONNECTOR_ERP_USERNAME and CONNECTOR_ERP_PASSWORD
# or CONNECTOR_ERP_HEADER="X-Api-Key: ..."
```

For accounts, it holds a client you registered at the service, with the return address
`http://localhost:<port>/_sf/connect/callback`. Then open `/_sf/connect/agenda` on your app, for a
`delegated` connector or an `application` one:

```sh
OAUTH_GOOGLE_CLIENT_ID=...
OAUTH_GOOGLE_CLIENT_SECRET=...
# or OAUTH_MICROSOFT_CLIENT_ID, _CLIENT_SECRET and _TENANT
# or, for the connector `crm` of type `oauth2`:
CONNECTOR_CRM_URL=https://api.example.com
CONNECTOR_CRM_AUTHORIZE_URL=https://example.com/oauth/authorize
CONNECTOR_CRM_TOKEN_URL=https://example.com/oauth/token
CONNECTOR_CRM_CLIENT_ID=...
CONNECTOR_CRM_CLIENT_SECRET=...
```

## In a test

```ts
const t = testApp({
  app,
  definitions: [listOrders],
  connections: { erp: { url: "https://erp.test/api", auth: { kind: "bearer", token: "t-1" } } },
  http: { "GET erp.test/api/orders": json([{ id: 1 }]) },
});
```

`personConnections` gives accounts to people, by id. Whoever has none is not connected:

```ts
const t = testApp({
  app,
  definitions: [bookVisit],
  personConnections: { marie: { agenda: { account: "marie@moreau.fr" } } },
  http: { "www.googleapis.com/calendar/v3/calendars/primary/events": json({}) },
});
await t.as({ id: "marie" }).run(bookVisit, {});
```
