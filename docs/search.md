# Search

The glass beside an app's name, or `Cmd K` (`Ctrl K`), opens one window that looks in every app of the
Organization the person may open. An app joins in two steps.

## Answer the search

Write a query that takes `SearchInput` and gives back `SearchOutput`. It runs as the person who
searches: it returns only what they may read, like any other query of the app.

```ts
import { query, SearchInput, SearchOutput } from "@stackforge/sdk";

export const findPages = query(
  {
    name: "pages.find",
    description: "Finds the pages that match a text.",
    access: "read",
    input: SearchInput,
    output: SearchOutput,
  },
  async ({ text, limit }, ctx) => {
    const found = await ctx.pages.search(text, { limit });
    return {
      hits: found.map(({ row, excerpt, approximate }) => ({
        title: row.title,
        path: `/pages/${row.id}`,
        excerpt,
        approximate,
      })),
    };
  },
);
```

`ctx.pages.search` needs a `search` on the table: `table("pages", { ... , search: { title: 5, body: 1 } })`.

A result has a `title` and a `path`, the address of its page in the app. It may have an `excerpt`, a
short `detail` shown at the end of the line (a key, a place), a `status` drawn as a mark (`backlog`,
`todo`, `progress`, `review`, `done`, `canceled`), and `approximate` when it was found despite a typing
mistake. `more: true` tells that there are others.

Then publish it as `search` in the app's bridges:

```ts
export const wiki = bridge({
  major: 1,
  provides: { search: { action: "pages.find", version: "1.0.0" } },
});
```

An app has 4 seconds to answer. One that is late or fails is named in the window, and the results of the
others show anyway.

## Show the window

In the app's shell:

```tsx
import { navigate, searchApps, useLauncher } from "@stackforge/sdk/pages";
import { AppSearch } from "@stackforge/ui/search";

const launcher = useLauncher();
// <WorkspaceShell tools={...}>
launcher ? (
  <AppSearch
    apps={launcher.apps}
    current={launcher.current}
    search={searchApps}
    navigate={navigate}
    commands={[{ id: "new-page", label: "New page", shortcut: ["C"], run: openNewPage }]}
  />
) : null;
```

`commands` are what the app can do from the window. The first four show before anything is typed, the
others are found by their name. The window does not listen to their shortcuts: it only shows them.
