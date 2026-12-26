import { page } from "@stackforge/sdk";

import { inDesk } from "../../../../shared/ui/frame.tsx";
import { Settings } from "../settings.tsx";

const SettingsPage = inDesk(Settings);

export const settingsPage = page(
  { name: "settings", path: "/settings", title: "Settings", access: "read" },
  SettingsPage,
);

export const settingsSectionPage = page(
  { name: "settings-section", path: "/settings/:section", title: "Settings", access: "read" },
  SettingsPage,
);
