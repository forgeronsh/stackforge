# Webhooks your app sends

Another product can be told when something happens in your app: a deal is won, an order is paid. The
app says which events may leave. The owner of the Organization says where they go.

## In the code

Mark the event, and emit it as any other:

```ts
export const dealWon = event({
  name: "deal.won",
  description: "A deal was won.",
  payload: z.object({ id: z.string(), amount: z.number() }),
  webhook: true,
});
```

```ts
export const win = action(
  { name: "deals.win", description: "Wins a deal.", access: "write", input, emits: ["deal.won"] },
  async ({ id }, { deals, events }) => {
    const deal = await deals.win(id);
    events.emit("deal.won", { id, amount: deal.amount });
  },
);
```

Without `webhook: true` the event stays inside the app. An action that fails sends nothing.

## Give an address

```bash
stackforge webhooks add crm https://hooks.example.com/crm deal.won --cloud
```

This prints a secret, once. Give it to who receives the events.

| Command | What it does |
| ------- | ------------ |
| `stackforge webhooks` | Lists the addresses, with the last answer of each |
| `stackforge webhooks events whk_… deal.won deal.lost` | Changes the events sent to it |
| `stackforge webhooks stop whk_…` | Sends nothing there; `start` sends again, from the next event on |
| `stackforge webhooks new-secret whk_…` | Makes another secret; the one before still signs for a day |
| `stackforge webhooks remove whk_…` | Removes it |

The commands change the server of this folder (`.stackforge/serve`), another one with
`--state <folder>` (`/var/lib/stackforge` for `stackforge host`), or Forgeron Cloud with `--cloud`.
There, only the owner of the Organization runs them.

An address is `https`, with a public name. A server of your own can open some internal ones, see
[Host your apps on your own server](self-host.md#what-an-app-can-reach). An app sends to 20 addresses
at most, and each call counts as one of its calls outside. A restored Organization writes to nobody: give the addresses again.

## What is received

```http
POST /crm
content-type: application/json
webhook-id: msg_…
webhook-timestamp: 1798189200
webhook-signature: v1,…

{"type":"deal.won","timestamp":"2026-12-25T09:00:00Z","data":{"id":"d_1","amount":1200}}
```

The format is [Standard Webhooks](https://www.standardwebhooks.com), which has libraries to check the
signature. Another Stackforge app needs only `on.webhook({ secret: "CRM_HOOK" })`.

- Answer with a 2xx within a few seconds, and work after. Any other answer is tried again: nine
  tries, the last one about a day after the first.
- `webhook-id` is the same at each try. Leave alone one you already have.
- Events may arrive in another order than they happened: read `timestamp`.
- Answer 410 to receive nothing more: the address is stopped.

The [description of the API](machines.md#a-client-in-your-language) lists these events too, with
their payload.

## Try it

```ts
const t = await testApp({
  app,
  definitions,
  webhooks: { "https://hooks.example.com/crm": ["deal.won"] },
  http: { "hooks.example.com": status(204) },
});
await t.run(win, { id: "d_1" });
expect(t.http.calls[0]!.json()).toMatchObject({ type: "deal.won", data: { amount: 1200 } });
```

`stackforge dev` sends no webhook.
