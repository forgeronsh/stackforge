// Sign-in and security: how members prove who they are, and how long a session lasts. Nothing behind it yet, so the page says so.
import { page } from "@stackforge/sdk";

import { Pending } from "../../../../shared/ui/pending.tsx";

function SettingsSignIn() {
  return (
    <Pending
      title="Sign-in and security"
      sub="How members prove who they are, and how long a session lasts."
      scene="done"
      now="Passkeys and codes by mail"
      description="Every member signs in with a passkey or a code by mail. Sign in with Forgeron is turned on or off in the Forgeron Cloud console."
      holds={[
        "Company sign-in (Google Workspace, Microsoft Entra, Okta)",
        "Session length and the steps that ask for a passkey again",
        "Allowed mail domains",
      ]}
    />
  );
}

export const settingssigninPage = page(
  {
    name: "settings-sign-in",
    path: "/settings/sign-in",
    title: "Sign-in and security",
    access: "read",
  },
  SettingsSignIn,
);
