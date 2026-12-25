# Connectors

A connector is an API whose address and key your Organization chooses: an ERP, an internal service, a
tool with an API key. The app names it, an administrator connects it, and the app never sees the key.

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

## In `stackforge dev`

`.env.local` holds the connection, for the connector `erp`:

```sh
CONNECTOR_ERP_URL=https://erp.example.com/api
CONNECTOR_ERP_TOKEN=...
# or CONNECTOR_ERP_USERNAME and CONNECTOR_ERP_PASSWORD
# or CONNECTOR_ERP_HEADER="X-Api-Key: ..."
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
