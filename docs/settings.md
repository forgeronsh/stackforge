# Settings and flags

A setting is a choice that belongs to whoever runs the app: from which amount a purchase needs an
approval. A flag opens new code to some people, then to all. Both change without a new version.

```ts
// modules/purchases/settings/approval-above.setting.ts
import { setting, z } from "@stackforge/sdk";

export const approvalAbove = setting({
  name: "approval.above",
  label: "Amount from which a purchase needs an approval",
  scope: "team",
  schema: z.number().min(0).default(500),
});
```

```ts
// modules/purchases/flags/new-editor.flag.ts
import { flag } from "@stackforge/sdk";

export const newEditor = flag({
  name: "new.editor",
  description: "The new purchase editor.",
  until: "2027-03-31",
});
```

```ts
handler: async (input, { settings, flags }) => {
  const status = input.amount >= settings.get(approvalAbove) ? "pending" : "approved";
  if (flags.on(newEditor)) {
    // ...
  }
};
```

- **Reading** takes no `await`: the values are there before the code runs, and stay the same until it ends.
- **Type**: `settings.get` gives what the schema gives, here a `number`.
- **Default**: the schema ends with `.default(...)`, so an app works before anyone sets anything. Where
  no default is safe, write `required: true`: reading it throws `UNAVAILABLE` until it has a value.
- **What changes together** is one setting that holds an object. Its schema may compare two fields.
- **In a page**: nothing is sent by itself. A query returns what the page needs.

A key or a password is not a setting: use `secrets` in `app.ts`. A flag protects nothing: use `access`.

## Whose value counts

`scope` says how close to a person a setting goes: `instance` (by default), `team` or `person`. A flag
goes to all three. The first of these that has a value counts, and nothing adds up:

1. the value of everyone, when it is locked;
2. the person's own;
3. the one of their teams, in the order of the teams;
4. the value of everyone;
5. the default in the code.

A flag can be on for a part of the people, `20` percent for example. A person always gets the same
answer, and going up to 50 takes it from nobody. In a small organization, open it to a team instead: 20
percent of 10 people may well be nobody.

A job, a machine and a visitor belong to no team: they read the value of everyone.

## When the code changes

- A value the new schema refuses is passed over, with a line in the logs, and the next one in the list
  counts. It is not erased: going back to the version before finds it again.
- To rename a setting or a flag, give its old name: `was: "approval.above"`.

## In `stackforge dev`

`.stackforge/settings.json` gives the values, by whom they are for. The next request reads them.

```json
{
  "everyone": { "approval.above": 1000, "new.editor": true },
  "team:finance": { "approval.above": 200 },
  "person:per_01JFXCAM000000000000000000": { "theme": "dark" }
}
```

## In a test

```ts
const t = testApp({
  app,
  definitions: [purchases],
  people: { lea: { email: "lea@moreau.fr", teams: ["finance"] } },
  settings: { "approval.above": 1000 },
  flags: { "new.editor": true },
});

t.settings.set(approvalAbove, 200, { team: "finance" });
t.flags.turn(newEditor, true, { percent: 20 });
```

Without a value, a test reads the default of the code. A value the schema refuses throws.
