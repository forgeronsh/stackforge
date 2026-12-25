# hello

The smallest Stackforge app: one module, one table, one action, one query, one page, their tests. It is
the app that `stackforge create` copies and that the end-to-end test of the CLI runs.

- `app.ts`: what the app is (id, name, modules), read without running it.
- `modules/greetings/`: the module, folder by kind, each file with its test.
- `modules/greetings/ui/pages/home.page.tsx`: the page at `/`, a React component drawn in the
  browser. It calls the query and the action with `useQuery` and `useAction` of
  `@stackforge/sdk/pages`; the stylesheet it imports goes into the pages' stylesheet.
- `modules/greetings/routes/export-greetings.route.ts`: a route, `/greetings.csv`, which answers with
  a file.
- `public/`: files served as they are (`/favicon.svg`).
- `migrations/`: the SQL of the table, checked against it by `greetings.table.test.ts`.

In dev, `http://127.0.0.1:4400/` opens the page, and reloads it after every change. `POST /api/greetings.sayHello` with `{ "name": "Ada" }` greets someone and
`GET /api/greetings.list` lists the greetings.
