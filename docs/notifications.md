# Notifications

A message says one thing to a person, written once for each place it shows:

```ts
import { message } from "@stackforge/sdk";
import { z } from "zod";

export const late = message(
  { name: "payment.late", payload: z.object({ id: z.string(), invoice: z.string() }) },
  {
    "in-app": (p) => ({ title: `${p.invoice} is late`, link: `/invoices/${p.id}` }),
    push: true,
    email: (p) => ({ subject: `${p.invoice} is late`, body: "Have a look." }),
  },
);
```

`await notify(person, late, { id, invoice })` in an action, a job or a handler sends it. Each text needs
its permission in `app.ts`: `notifications.in-app`, `notifications.push`, `email.send`.

| Text     | Where it shows                                | When                                         |
| -------- | --------------------------------------------- | -------------------------------------------- |
| `in-app` | The inbox of the person, the same in each app | At once                                      |
| `push`   | Their computers and phones, no page open      | After 1 minute, if they have not read it     |
| `email`  | Their mailbox                                 | After 5 minutes, if they have not read it    |

With `urgent: true` in the options of the message, `push` leaves at once.

## On a device

`push: true` shows the `in-app` text. Write another one when the screen of a phone, which anyone may
see, should say less. With a `tag`, the device shows only the last one of those that have it:

```ts
push: (p) => ({ title: "An invoice is late", tag: p.id }),
```

It always opens the `link` of the `in-app` text, so a message with a `push` has both.

A person adds each browser once, for all the apps of the Organization. Offer it in your settings page:

```tsx
import { usePush } from "@stackforge/sdk/pages";

function Devices() {
  const push = usePush();
  if (push.status === "on") return <button onClick={push.remove}>Turn off on this device</button>;
  if (push.status === "off") return <button onClick={push.add}>Turn on on this device</button>;
  return null;
}
```

`push.add()` leads to the page of the Organization that asks for the permission of the browser, then
back to yours. On an iPhone, that page is first added to the home screen: iOS asks for it. Signing out
stops the notifications of the browser.

Each person can turn the pushes off for an app or for one message. In a test, `t.outbox.push` holds what
the devices show: see [Tests](testing.md).

## What to know

- A push may be lost: a phone that stays off for a day, a person who added no device. What matters is
  in the inbox, and in the mail.
- The message travels encrypted: the services of Google, Apple, Mozilla and Microsoft carry it without
  reading it.
