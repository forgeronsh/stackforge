# Test an app

`testApp` runs an app in memory, on the same host code as Forgeron Cloud: the same checks, the
same errors, the same audit. It needs no network, no server and no particular test runner.

```ts
import { json, status, testApp } from "@stackforge/sdk/testing";

import app from "../app.ts";
import * as orders from "../modules/orders/index.ts";

const t = testApp({
  app,
  definitions: [orders],
  http: {
    "POST api.pay.example/charges": [status(503), json({ id: "ch_1" })],
    "*.geo.example/*": (request) => json({ asked: request.url }),
  },
});

await t.run(orders.pay, { order: "o1" });
expect(t.outbox.email).toHaveLength(1);
```

## The world outside

`http` says what each address answers to `ctx.http.fetch`, once the host let the address through.

- An address is `[METHOD ]host[/path]`. `*` stands for anything, and an address without a path is
  the whole host. The query counts only when the address has one.
- A list gives its answers one after the other, and the last one stays.
- `down()` is an address that cannot be reached, `down("timeout")` one that answers too late.
- The first address that fits decides. One that no address fits is refused, and the error names it.
- `t.http.calls` holds what the app asked, `t.http.reply(address, answer)` changes an answer.

## Failures

`t.fail(call, options)` makes a call of the host fail as it would in production, whatever part of
the app makes it. `kv.*` covers a whole family of calls.

```ts
t.fail("kv.get", { times: 2, error: "timeout" });
t.fail("http.fetch", { on: "api.pay.example", error: "rate_limited", retryAfter: 30 });
const fault = t.fail("blob.put", { answerLost: true }); // the file is written, the app sees an error
fault.clear();
t.recover(); // ends them all
```

| Option       | What it does                                                           |
| ------------ | ---------------------------------------------------------------------- |
| `error`      | What the host answers. `unavailable` when absent                       |
| `times`      | How many calls fail. Every one when absent                             |
| `after`      | How many calls go through first                                        |
| `on`         | Only this queue, secret, channel, job, bridge, or host of `http.fetch` |
| `retryAfter` | The seconds the host says to wait                                      |
| `answerLost` | The host does the work, and the app does not get the answer            |

The rows a test reads and writes itself (`t.rows`, `t.seed`) never fail.

## Realtime

`t.join(channel, { key, presence })` opens a page of the current person on a channel. It is refused
as a real page is: by the channel's `access`, or by its `authorize` action.

```ts
const alice = await t.as({ id: "alice", levels: ["read"] }).join("order", { key: "o1" });
await t.run(orders.pay, { order: "o1" });
expect(alice.messages).toEqual([{ event: "paid", data: { order: "o1" }, from: null }]);
```

A page has `messages`, `members` (who is present), `send(event, data)`, `presence(state)` and
`close()`. `t.published` holds every message of the app, whoever listens.

## Secrets

`t.secrets.set(name, value)` changes a secret while the app runs, and `t.secrets.unset(name)` removes
it. A third argument, `{ person: "alice" }`, is for a secret that each person gives.

## The same failures in `stackforge dev`

While `stackforge dev` runs, another terminal makes its calls fail. Nothing in the app changes, and
a server of an Organization has no such command.

```sh
stackforge simulate fail email.send --times 2 --error rate_limited --retry-after 30
stackforge simulate fail http.fetch --on api.pay.example --error timeout
stackforge simulate fail "kv.*"
stackforge simulate fail            # what fails now
stackforge simulate fail --clear    # every call goes through again
```
