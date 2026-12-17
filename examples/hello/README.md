# hello

The smallest Stackforge app: one module, one table, one action, one query, their tests. It is
the app that `stackforge create` copies and that the end-to-end test of the CLI runs.

- `app.ts`: what the app is (id, name, modules), read without running it.
- `modules/greetings/`: the module, folder by kind, each file with its test.
- `migrations/`: the SQL of the table, checked against it by `greetings.table.test.ts`.

In dev, `POST /api/greetings.sayHello` with `{ "name": "Ada" }` greets someone and
`GET /api/greetings.list` lists the greetings.
