// Integrations: the services the apps of the Organization reach. Nothing behind it yet, so the page says so.
import { page } from "@stackforge/sdk";

import { Pending } from "../../../../shared/ui/pending.tsx";

function SettingsIntegrations() {
  return (
    <Pending
      title="Integrations"
      sub="The services the apps of the Organization reach."
      scene="parts"
      now="No integration yet"
      description="Apps declare the services they reach in their manifest: they will show here."
      holds={[
        "Mail, calendars and drives connected once for every app",
        "Webhooks out of the Organization",
      ]}
    />
  );
}

export const settingsintegrationsPage = page(
  {
    name: "settings-integrations",
    path: "/settings/integrations",
    title: "Integrations",
    access: "read",
  },
  SettingsIntegrations,
);
