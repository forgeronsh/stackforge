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
holds what was erased, and restoring it brings that back.

## Try it

In `stackforge dev`, the mails are files whose subject shows in the terminal, with the code. In a test,
`app.guest(id)` acts as a guest:

```ts
await app.guest(id).run(myOrders, {});
```
