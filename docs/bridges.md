# Bridges: apps that work together

An app of an Organization can use what another one offers. It calls an operation of that app, or
runs some code when something happens there. Both sides say so in `bridges/`, and an admin sees it
before the app is installed. `examples/orders` and `examples/stock` show all of it.

## What an app opens

```ts
// orders/bridges/orders.bridge.ts
export const ordersBridge = bridge({
  major: 1,
  provides: {
    "order-placed": { event: "order.placed", version: "1.0.0" },
    "mark-ready": { action: "orders.markReady", version: "1.0.0", unattended: true },
  },
});
```

Each name is a contract, held by a hash of its schemas. A release that changes one within the same
major version is refused while an installed app uses it.

An event is told to every app that consumes it, whoever may read it in yours. Publish ids, not
contents: the other app then asks for what it needs, with the rights it has.

## What an app uses

```ts
// stock/bridges/orders.consume.ts
export const orderPlaced = consume({
  name: "order-placed",
  app: "local.orders",
  event: "order-placed",
  major: 1,
  payload: z.object({ orderId: z.string(), item: z.string(), quantity: z.int().min(1) }),
});
```

An operation has `operation`, `input` and `output` in place of `event` and `payload`. The app needs
the permission `bridges.consume` in `app.ts`.

## React to another app

```ts
export const reserveOrder = trigger(
  { name: "reserve-order", on: on.bridge(orderPlaced) },
  async ({ data }, { reservations, bridges }) => {
    // ...
    await bridges.call(markReady, { orderId: data.orderId });
  },
);
```

- The other apps are told once the action that emits the event is saved, never of one that failed.
- The code runs once per event. If it fails, nothing it wrote is kept, and it runs again for about
  a day. What it did in another app stays done: call operations that can be repeated.
- Events may come out of order. They can also come late: read the current state when it matters.

## Who is calling

| The call comes from                | The other app sees                | It may do                                 |
| ---------------------------------- | --------------------------------- | ----------------------------------------- |
| A person's request (an action...)  | that person                       | what that person may do in the other app  |
| A job, a trigger or a workflow     | your app (`ctx.person.kind: app`) | the one operation called, nothing else    |

The second line is a call with nobody behind it. It needs three things: the other app opens the
operation with `unattended: true`, your `consume()` says `unattended: true`, and `app.ts` asks for
`bridges.unattended`, which an admin grants. Without one of them, the call is refused.

An app called that way cannot call a third one in the same request. It can emit an event, whose
trigger may.

## What stops a mistake

- **Loops.** Two apps that react to each other stop after 8 steps. The server counts them, not the
  apps. A cron, a timer or a queue starts from 0 again: they count in the quota of jobs.
- **Another developer.** An admin approves the identifier of an app, whoever holds it at that
  moment. From then on, if another developer takes over one of the two identifiers, or a version
  comes whose developer no seal proves, calls and events stop until an admin approves a version of
  your app again. A version sent by a service key for a person's app proves no developer: seal it
  from a device, or approve again.
- **The log.** Both apps keep each call and each event that was heard, with who made it.

## Try it

`stackforge serve examples/orders examples/stock` runs both. `stackforge dev` runs one app: its
events reach nobody, and its calls answer that the other app is not there. In tests,
`testApp({ providers })` stands in for the other app, `t.tell(orderPlaced, data)` sends an event and
`t.events.published("order-placed")` lists the ones your app told.
