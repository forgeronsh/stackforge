# Routes

A `route()` answers HTTP itself, at a path of the app: a file to download, a feed a calendar reads, a
page of another kind, a stream. For what your pages, Claude or the CLI call, write an `action()` or a
`query()` instead: they come with their input form, their tool and their log.

```ts
import { csv, route } from "@stackforge/sdk";

export const exportDeals = route(
  {
    name: "deals.export",
    description: "Every deal, as a CSV file.",
    method: "GET",
    path: "/deals.csv",
    access: "read",
  },
  (_, { deals }) => csv(deals.each(), { filename: "deals.csv", columns: { title: "Title" } }),
);
```

It lives in `modules/<module>/routes/`. It answers members of your Organization who have its `access`
level, like an action.

- **Path**: `/deals.csv`, `/planning/:key.ics` (`params.key`), `/files/*` (`params["*"]`). The most
  precise path answers, before the pages. The build refuses two routes at the same address, a route
  that hides a page, and the paths of the runtime (`/api`, `/mcp`, `/cli`, `/_sf`).
- **Input**: with a Zod `input`, the query string of a `GET`, else the JSON or form body, checked
  before your code runs. Without it, read `request` yourself. A body is 10 MiB at most.
- **Writes**: a `GET` only reads. The writes of the others are saved when the function returns its
  answer; a function that throws saves nothing.
- **Answer**: any `Response`, or `csv(rows, options)` and `sse(produce)`. Nothing is kept by the
  browser unless you set `cache-control`. HTML you write yourself runs apart from the app's pages, without
  their cookies.

## Streams

`sse()` sends events as they come. The answer has left when it runs, so the code reads, and writes
through an action, with `ctx.call`:

```ts
({ request }, ctx) =>
  sse(async (send) => {
    for await (const step of work(request.signal)) {
      await ctx.call(saveStep, step);
      await send(step, { event: "step" });
    }
  });
```

A stream lasts as long as its reader stays. Every few minutes their session is read again: it is cut
when they signed out, or lost an access level they had. For work that must end even when nobody
reads, use `workflow()`.

## Tests

`app.fetch(path, init)` of `testApp` asks a route as a browser would:

```ts
const file = await app.fetch("/deals.csv");
expect(await file.text()).toContain("Title");
```
