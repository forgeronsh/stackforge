# Open an app to anyone

An app answers the members of your Organization, at `notes.<your domain>`. What it opens to anyone,
without an account, answers at a second address, `notes-public.<your domain>`, and only there.
Nothing is open until you write it, and an admin approves it at install. To know who comes, let them
sign in as [guests](guests.md).

```ts
export const sendRequest = action(
  {
    name: "contact.send",
    description: "Someone writes to us.",
    access: "write",
    audience: "public",
    rateLimit: { per: "caller", max: 5, window: "1h" },
    input: z.object({ email: z.email(), text: z.string().max(2000) }),
  },
  ({ email, text }, { requests, ids }) =>
    requests.insert({ id: ids.next("req"), email, text }),
);
```

- **`audience: "public"`**, on an `action()`, a `query()`, a `route()` or a `page()`: members still
  need the `access` level, visitors need nothing.
- **`rateLimit`** is required: `per: "caller"` counts each visitor, `per: "app"` all of them.
- **`public.expose`**, in the `permissions` of `app.ts`, with the reason the admin reads. The build
  adds the exact list of what is open: a version that opens more asks again.

`ctx.caller` says who asks: `{ kind: "user" }` for a member, `{ kind: "anyone" }` for a visitor. Its `id`
is the same for one network during a day and tells no address.

## Pages

```tsx
export const contact = page(
  { name: "contact", title: "Contact", path: "/contact", access: "read", audience: "public" },
  () => <ContactForm />,
);
```

Visitors get the open pages in a JavaScript file of their own, without the code of the pages for the
members. So a page open to anyone lives in its own file, and what it imports is public: keep the
components of the members out of it. The files of `public/` stay at the members' address, except the
icon.

### Inside another site

`embed: true`, on a page with an `audience`, lets another site show it in an `<iframe>`: a chat, a
booking form. No site does until an admin lists it, by its address:

```sh
stackforge embeds notes --add https://www.example.com
```

Add `--cloud` for an app on Forgeron Cloud; `--remove` takes a site off the list. Browsers refuse to
show the page anywhere else, and never show the other pages of the app. A guest who signs in inside
the frame is signed in within that site alone. A browser that blocks the cookies of frames does not
keep them signed in: offer a link to the page too.

## Data

Every table is closed to a visitor's request, even inside an open action. A table says what it
opens:

```ts
export const requests = table("requests", {
  row: z.object({ id: z.string(), email: z.string(), text: z.string() }),
  outside: { public: { insert: true } },
});
```

`insert` lets a visitor add rows; `read`, a filter, with `columns`, lets them see those columns of
the rows it keeps. They change and delete nothing. When the code needs more, give the operation
`asApp: "<why>"`: it finds the app's own access in `ctx.asApp`, and the admin reads the reason.

## Limits

A visitor sends 1 MiB at most, and asks 120 times a minute at most. All visitors together take at
most half of the app's `requests` quota: members keep the rest.

An open action costs the visitor's browser about a second of computing, which slows robots down.
`action()` of `@stackforge/sdk/pages` does it, with nothing to write. A program that is not a page
calls a `route()` instead.

The `visits` quota limits their requests in 24 hours. An admin sets it like any other quota, and
closes the public address with `visits=0`: it answers 404, and the members go on.

## Try it

`stackforge dev` serves the public address at `http://<app>-public.localhost:<port>`. In a test,
`app.anyone()` acts as a visitor:

```ts
await app.anyone().run(sendRequest, { email: "ada@example.com", text: "Hello" });
```

On your own server the address needs no setting: the `*` name of your domain covers it, and its
certificate is asked for once an app opens something.
