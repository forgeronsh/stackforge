// API and deploy keys: keys for scripts and for the CI that deploys apps. Nothing behind it yet, so the page says so.
import { page } from "@stackforge/sdk";

import { Pending } from "../../../../shared/ui/pending.tsx";

function SettingsKeys() {
  return (
    <Pending
      title="API and deploy keys"
      sub="Keys for scripts and for the CI that deploys apps."
      scene="parts"
      now="No key yet"
      description="Deploys go through stackforge deploy, signed in as a developer, for now."
      holds={[
        "Service keys for a CI, with the apps they may deploy",
        "API keys for scripts, with their access levels",
        "When each key was last used, and revoking it",
      ]}
    />
  );
}

export const settingskeysPage = page(
  { name: "settings-keys", path: "/settings/keys", title: "API and deploy keys", access: "read" },
  SettingsKeys,
);
