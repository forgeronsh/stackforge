import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const reportsPage = page(
  { name: "reports", path: "/reports", title: "Reports", access: "read" },
  App,
);
