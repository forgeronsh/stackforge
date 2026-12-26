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

## The time

The clock of a test stands still, at 2027-01-01T09:00:00Z or at the option `now`. Moving it moves the
time of the app and of the host: a key expires, a file address too.

```ts
await t.run(orders.remind, { order: "o1", days: 3 });
await t.clock.advance("3 days"); // the timers and the crons in between ran, in order
expect(t.outbox.email).toHaveLength(1);
```

- `await t.clock.advance(span)` lets the time pass. The timers, the crons and the new tries that come
  due run one after the other, each at its own time. A workflow that sleeps or waits goes on. A span is `"30s"`, `"90 minutes"`, `"3 days"`
  or milliseconds.
- `t.clock.set(date)` and `t.clock.jump(span)` go there at once. The crons in between do not fire.
- After each `t.run`, the handlers of the events it emitted have run. One that fails is in `t.logs`,
  with the time of its next try, and `advance` brings that try.
- `t.runJob(trigger)`, `t.runSchedule(trigger, input)` and `t.runWebhook(trigger, { event, data })`
  run now a trigger of `on.cron`, `on.timer` or `on.webhook`. Its failure fails the test.

## The address of the app

`app.url("/orders/12")` gives an app the full address of one of its pages, in an action as in a job.
It is the address of the members, also when a visitor or a guest asks. A test sets it with the option `domain`:

```ts
const t = testApp({ app, definitions: [orders], domain: "orders.example.com" });
await t.run(orders.remind, { order: "12", days: 0 });
expect(t.outbox.email[0].text).toContain("https://orders.example.com/orders/12");
```

## A server that stops

`t.crash(job, { afterStep: "charge" })` stops the app in the middle of the next run of a job, a
schedule, a handler or a workflow, right after that step. The host then runs it again from its saved steps, as it
does when a server goes down. Without `afterStep`, it stops as it starts.

```ts
t.crash(billing, { afterStep: "charge" });
await t.runJob(billing);
expect(t.http.calls).toHaveLength(1); // charged once
```

## The world outside

`http` says what each address answers to `ctx.http.fetch`, once the host let the address through.

- An address is `[METHOD ]host[/path]`. `*` stands for anything, and an address without a path is
  the whole host. The query counts only when the address has one.
- A list gives its answers one after the other, and the last one stays.
- `down()` is an address that cannot be reached, `down("timeout")` one that answers too late.
- The first address that fits decides. One that no address fits is refused, and the error names it.
- `t.http.calls` holds what the app asked, `t.http.reply(address, answer)` changes an answer.
- `webhooks` gives the addresses that receive its events: see [Webhooks your app sends](webhooks.md#try-it).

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

## Mails

`ctx.email.send` gives an id, and `ctx.email.get(id)` says what became of the mail, recipient by
recipient. A test plays what comes back:

```ts
await t.run(orders.remind, { order: "o1" });
const [mail] = t.outbox.email;
await mail.bounce({ reason: "550 5.1.1 User unknown" }); // or mail.deliver(), mail.complain()
```

`{ to: "ada@example.com" }` is for one recipient, all of them without it. The triggers of
`on.mailStatus` have run once it is awaited:

```ts
export const returned = trigger(
  { name: "reminder-returned", on: on.mailStatus({ tag: "reminder", status: ["bounced", "blocked"] }) },
  async ({ data }, { orders }) => orders.update(data.thread, { unreachable: true }),
);
```

An app that receives mail has the permission `email.receive` and an address in a trigger. `t.inbox`
writes to it, or answers a mail of the app:

```ts
export const support = trigger(
  { name: "support-mail", on: on.mail({ address: "support" }) },
  async ({ data: mail }, { email, tickets }) => {
    if (mail.thread) return tickets.addMessage(mail.thread, { text: mail.reply });
    const ticket = await tickets.open({ from: mail.from.email, subject: mail.subject });
    await email.reply(mail, { text: "We have it.", thread: ticket.id });
  },
);

await t.inbox.receive({ to: "support", from: "lea@client.example", subject: "Down", text: "Help" });
await t.inbox.reply(t.outbox.email[0], { text: "Still down" }); // comes back with the same `thread`
```

- `from` is anyone, `{ person: "lea" }` for a member, and `verified: false` is a forged sender.
- `t.inbox.receive` gives what the sender's server is told: `{ accepted: true }`, or
  `{ accepted: false, reason }` for a mail sent back.
- `mail.reply` is the text without the conversation quoted under it. `mail.html` runs and loads
  nothing. `mail.attachments` are files of the app, by their `key`, when `resources.blob` takes them.
- `t.inbox.receive({ to: await email.address({ to: "support", thread: "project-7" }), ... })` writes
  to the address of one subject.

After a `bounce` or a `complain`, no mail leaves for that address any more: the next ones are
`blocked`, for every app of the Organization, until an admin unblocks it.

## Notifications and their mails

`notify("lea", late, { … })` leaves the `in-app` text of a message in Léa's inbox at once. Its `email`
text leaves 5 minutes later, only if she did not read the notification. A message without an `in-app`
text sends its mail at once, and so does one whose app may not notify.

```ts
await t.run(remind, { invoice: "F-204" });
expect(t.outbox["in-app"]).toHaveLength(1);
expect(t.outbox.email).toHaveLength(0);
await t.clock.advance("5m");
expect(t.outbox.email).toHaveLength(1);
```

- `t.notifications.read("lea")` reads all she has: the mails that wait no longer leave.
- `t.notifications.mail("lea", "never")` is what she chooses for herself: `wait`, `now` or `never`, for
  the whole app or for one message (`t.notifications.mail("lea", "now", late)`).

`stackforge dev` has no inbox: it keeps such a mail at once.

A `push` text shows on the devices of the person when the notification stayed unread for a minute, or at
once when the message is `urgent`. In a test, each person has one device:

```ts
await t.run(remind, { invoice: "F-204" });
await t.clock.advance("1m");
expect(t.outbox.push).toMatchObject([{ to: "lea", content: { title: "F-204 is late" } }]);
```

`t.notifications.push("lea", "off")` turns them off for her, for the whole app or for one message. See
[Notifications](notifications.md).

## Chat channels

A message with a `chat` text can go to a channel of Slack or Teams. The code gives the channel a name
of its own; an admin connects that name to a real channel (`stackforge chat connect`).

```ts
export const late = message(
  { name: "invoice.late", payload: z.object({ customer: z.string(), days: z.number() }) },
  {
    chat: (p) => ({
      title: `${p.customer} is late`,
      fields: { Late: `${p.days} days` },
      link: { text: "See the invoice", path: "/invoices/7" },
    }),
  },
);

await notify({ channel: "sales" }, late, { customer: "Moreau", days: 12 });
```

A test and `stackforge dev` post nothing. `t.outbox.chat` holds what the app would have posted:

```ts
expect(t.outbox.chat[0]).toMatchObject({ channel: "sales", content: { title: "Moreau is late" } });
```

## Text messages

`ctx.sms.send` writes to a number. A message with an `sms` text writes to a person of the Organization,
and must be `urgent`: its text leaves 15 minutes after the notification, only if it is still unread.

```ts
await t.run(visits.remind, { visit: "v1" });
expect(t.outbox.sms[0]).toMatchObject({ to: "+33612345678", text: "We come at 9.", parts: 1 });
t.outbox.sms[0].deliver(); // or fail("no such number")
```

A provider bills a long text as several messages: `parts` says how many. One accent outside its alphabet
(`ê`, `ç`) leaves room for 70 characters instead of 160. A test and `stackforge dev` send nothing.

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

## Machines

`t.machine({ levels: ["read"] })` calls the app as a program with a key would: its own name, the
levels you say, and no person. See [Machines](machines.md).

```ts
const robot = t.machine({ levels: ["read"] });
expect(await robot.run(orders.list, {})).toHaveLength(2);
await expect(robot.run(orders.pay, { order: "o1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
```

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

## A webhook in `stackforge dev`

`stackforge simulate webhook` hands the app a delivery, as if its service had sent it. Nothing is
signed, so the secret needs no value.

```sh
stackforge simulate webhook                  # the webhooks of the app
stackforge simulate webhook invoice-paid --event invoice.paid --data '{ "amount": 1200 }'
stackforge simulate webhook invoice-paid --data @invoice.json --id evt_1
```

The same `--id` sent again starts nothing, as with the service.

## A mail in `stackforge dev`

`stackforge simulate mail` writes to an address of the app, as someone outside would. The app's
answer is kept as an `.eml` file, like every mail it sends here: nothing leaves the computer.

```sh
stackforge simulate mail                     # the addresses of the app
stackforge simulate mail support --from lea@client.example --subject Down --text "Nothing works"
stackforge simulate mail support+paris --attach photo.jpg
stackforge simulate mail support --file down.eml          # a real mail, saved by a mail program
stackforge simulate mail --reply last --text "Still down" # answers a mail the app sent
```

A mail sent back says why. `--unverified` is a forged sender, and `--automatic` an absence message.

`stackforge simulate bounce last` returns the last mail of the app, and `on.mailStatus` runs. It also
takes the id of a mail, `--to` for one recipient, `--reason`, and `--complaint` for a mail called
spam.
