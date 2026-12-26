import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const settingsPage = page(
  { name: "settings", path: "/settings", title: "Settings", access: "read" },
  App,
);
