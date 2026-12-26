import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const dealsPage = page(
  { name: "deals", path: "/deals", title: "Deals", access: "read" },
  App,
);
