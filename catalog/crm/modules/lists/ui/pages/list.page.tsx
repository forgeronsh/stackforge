import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const listPage = page(
  { name: "list", path: "/lists/:id", title: "List", access: "read" },
  App,
);
