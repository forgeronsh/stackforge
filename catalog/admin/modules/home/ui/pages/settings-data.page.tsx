// Data and backups: the Organization's data: backups, restores and exports. Nothing behind it yet, so the page says so.
import { page } from "@stackforge/sdk";

import { Pending } from "../../../../shared/ui/pending.tsx";

function SettingsData() {
  return (
    <Pending
      title="Data and backups"
      sub="The Organization's data: backups, restores and exports."
      scene="drop"
      now="No backup yet"
      description="Backups start with the first app that keeps data online."
      holds={[
        "Restore any app to a point of the last 30 days",
        "A full export of the Organization, whenever you want it",
        "Data domains and their owners",
      ]}
    />
  );
}

export const settingsdataPage = page(
  { name: "settings-data", path: "/settings/data", title: "Data and backups", access: "read" },
  SettingsData,
);
