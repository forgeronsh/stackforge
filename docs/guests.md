# Let customers sign in to an app

A guest is somebody who is no member of your Organization and signs in to one app: a customer who
follows their orders, a supplier who fills in a form. They come in at the app's
[public address](public.md), with a code sent by mail and no password. They see nothing else of the
Organization.

```ts
export default app({
  id: "acme.shop",
  name: "Shop",
  modules: ["orders"],
  guests: { signUp: "invited", keep: "12 months" },
  permissions: {
    "guests.sign-in": { level: "sensitive", why: "Customers follow their orders." },
  },
});
```

- **`signUp`**: with `invited`, only the people the app invites come in; with `open`, whoever asks.
  The sign-in page answers the same either way, so nobody learns who your customers are.
- **`keep`**: how long a guest is kept after their last visit, in `days` or `months`. There is no
  default: choose what your use needs.

Then open what they need with `audience: "guests"`, on an `action()`, a `query()`, a `route()` or a
`page()`. Members use it too, with their `access` level. The build lists all of it in the permission,
which an admin approves at install.

## Their rows

```ts
export const orders = table("orders", {
  row: z.object({ id: z.string(), guestId: z.string(), title: z.string() }),
  outside: { guests: { own: "guestId" } },
});
```

`own` names the field that holds the id of the guest. In their requests, `ctx.orders` then holds their
rows only: they read, add and change these, and delete none. Any other table is closed to them, but for
what it opens to anyone.

`ctx.caller` is `{ kind: "guest", id }`.

## Invite, export, erase

```ts
const { id } = await ctx.guests.invite({ email: "ada@example.com", path: "/orders" });
await ctx.orders.insert({ id: ctx.ids.next("ord"), guestId: id, title: "A lamp" });
```

- **`invite`** mails the way to a page of the public address, at once, and gives the guest's id. The same
  address keeps the same id. The mail gives no right: they sign in there with a code.
- **`get`** and **`list`** say who they are and when they last came.
- **`export`** gives what the app holds about one of them: who they are, and their rows.
- **`remove`** signs them out and erases them, with their rows, the rows that go with these
  (`onDelete: "cascade"`) and their history.

Each night, the host erases in the same way the guests who did not come for as long as `keep` says. A
guest stays while another row, such as an invoice, still points at one of theirs: the log says so.

What the app keeps elsewhere, such as files, is its own to export and delete. A backup made before still
holds the guest and their rows until it is too old to be kept, but restoring it does not bring them back:
see [Erase a row for real](erase-a-row.md).

## A link instead of an account

For one thing, such as a quote to read or a form to fill in, give a link: whoever holds it opens that page,
without signing in.

```ts
const { id, url } = await ctx.guests.link({
  to: "/quotes/:id",
  params: { id: quote.id },
  for: "30 days",
});
```

The page and its actions have `audience: "public"`, and the actions ask what the link opens:

```ts
export const readQuote = query(
  {
    name: "quotes.read",
    description: "Read the quote of a link.",
    access: "read",
    audience: "public",
    rateLimit: { per: "caller", max: 60, window: "1h" },
    asApp: "Whoever holds the link reads its quote.",
    input: z.object({}),
  },
  (_, ctx) => ctx.asApp.quotes.find(ctx.caller.link("/quotes/:id").id),
);
```

- **`ctx.caller.link(to)`** gives the parameters of the link, or refuses with `UNAUTHENTICATED` whoever
  holds none to this page. Never take the id from the input instead: anyone can write one there.
- Opening a link changes nothing, since mail filters open links too. Let a button run the action.
- **`ctx.guests.unlink(id)`** ends it at once. The address is told once: keep the id. Restoring a backup
  ends every link.
- Whoever gets the address forwarded can use it. For more than that, invite a guest.
- A link works in the actions and queries of its page, not in a `route()`.

## Try it

In `stackforge dev`, the mails are files whose subject shows in the terminal, with the code. In a test,
`app.guest(id)` acts as a guest:

```ts
await app.guest(id).run(myOrders, {});
await app.anyone({ link: url }).run(readQuote, {});
```
