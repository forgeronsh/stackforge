import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const dealPage = page(
  { name: "deal", path: "/deals/:id", title: "Deal", access: "read" },
  App,
);
