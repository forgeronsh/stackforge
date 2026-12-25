# Connectors

A connector is a service your app calls without ever seeing the key: an API whose address and key your
Organization chooses (`http`), or an account at Google, Microsoft or another service (`google`,
`microsoft`, `oauth2`), or a database you already have (`postgres`, `mysql`). The app names it, and
someone connects it.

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

## A database you already have

```ts
connectors: {
  sales: { type: "postgres", mode: "application", why: "Reads the orders of the old shop." },
  stock: { type: "mysql", mode: "application", write: true, why: "Updates the stock." },
},
```

```ts
type Order = { id: number; total: string };
const orders = await ctx.connectors.sales.query<Order>(
  "select id, total from orders where customer = $1",
  [input.customer],
);
const { affected } = await ctx.connectors.stock.execute("update items set n = ? where id = ?", [3, 7]);
```

- **Values**: always in the list, never in the text: `$1` for PostgreSQL, `?` for MySQL. A `Date`, a
  `Uint8Array` and an object (JSON) are fine.
- **Answers**: whole numbers past 2^53 and decimals are text, an instant is ISO 8601, bytes are a
  `Uint8Array`. More than 10 000 rows, or 8 MiB, is an error: ask for a page.
- **One statement at a time**, each in a transaction of its own, for 25 seconds at most.
- **`write`**: without it, the host opens a read-only transaction and refuses a statement that changes
  something. What really protects the database is the rights of the account you give: make one for
  Stackforge, with the tables it needs and nothing more.
- **Address**: an administrator gives `postgres://db.example.com:5432/sales` (or `mysql://`), and the name
  and the password apart. The connection is always encrypted, with a certificate of a public authority.
- **In Forgeron Cloud**: the database needs a public address that Cloudflare does not host itself, and a
  certificate of a private authority is refused. For any other, run [an agent](#a-private-network).
- **On your own server**: it also reaches the databases of your network that you name in
  `STACKFORGE_PRIVATE_HOSTS`. There, a certificate is not checked and encryption is not required.

## A private network

An API or a database that has no public address is reached by an agent: `stackforge agent`, a program
you run on a machine of that network. It calls Forgeron Cloud, so you open no port, and the addresses
and the passwords stay on that machine.

1. An administrator names the agent (`admin.agents.create`), and gets its address and its token, shown once.
2. On the machine, `/etc/stackforge/agent.toml` says what the agent may reach. It reaches nothing else.

   ```toml
   url = "https://moreau.forgeron.run/_sf/agent"
   token_file = "agent.token" # or STACKFORGE_AGENT_TOKEN

   [targets.sales]
   url = "postgres://db.lan:5432/sales"
   username = "stackforge"
   password_file = "sales.password"

   [targets.erp]
   url = "http://erp.lan:8069/api"
   token_file = "erp.token" # with header = "X-Api-Key" when it is not a bearer token
   ```

3. `stackforge agent check` says whether each target answers, and `stackforge agent start` runs the agent.
4. The administrator connects the connector to `agent://paris/sales` (the agent, then the target), with no
   key. The app does not change.

- **`write`**: a statement changes something only when the app declares `write: true` and the target says
  `write = true`.
- **When it is not there**: calls throw `UNAVAILABLE`. It connects again by itself, within a minute. Run
  two with the same file and the calls are shared; one is enough when the other stops.
- **To end it**: `admin.agents.delete`, or `admin.agents.create` again for a new token. Agents with the old
  token stop.
- **Its way out**: `HTTPS_PROXY` when it is set. The machine trusts the authorities of its system.
- **Certificates**: as on your own server, the one of a database at a private address is not checked.

With systemd:

```ini
[Service]
ExecStart=/usr/local/bin/stackforge agent start
Restart=on-failure
RestartSec=30
# Who alone may read /etc/stackforge:
User=stackforge

[Install]
WantedBy=multi-user.target
```

A server of your own needs no agent: it reaches its network by itself.

## In `stackforge dev`

`.env.local` holds the connection, for the connector `erp`:

```sh
CONNECTOR_ERP_URL=https://erp.example.com/api
CONNECTOR_ERP_TOKEN=...
# or CONNECTOR_ERP_USERNAME and CONNECTOR_ERP_PASSWORD
# or CONNECTOR_ERP_HEADER="X-Api-Key: ..."
```

For a database, one line is enough. It may be on your machine, without encryption:

```sh
CONNECTOR_SALES_URL=postgres://me:secret@localhost:5432/sales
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

A database is a function that answers each statement: rows, or how many it changed.

```ts
const t = testApp({
  app,
  definitions: [ordersOf],
  databases: {
    sales: (sql, [customer]) => (customer === "c-1" ? [{ id: 1, total: "12.50" }] : []),
  },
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
