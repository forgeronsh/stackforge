import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const peoplePage = page(
  { name: "people", path: "/people", title: "People", access: "read" },
  App,
);
