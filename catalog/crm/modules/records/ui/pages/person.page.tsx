import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const personPage = page(
  { name: "person", path: "/people/:id", title: "Person", access: "read" },
  App,
);
