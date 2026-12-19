// Billing: what the Organization pays, and to whom. Nothing behind it yet, so the page says so.
import { page } from "@stackforge/sdk";

import { Pending } from "../../../../shared/ui/pending.tsx";

function SettingsBilling() {
  return (
    <Pending
      title="Billing"
      sub="What the Organization pays, and to whom."
      scene="tray"
      now="Nothing is billed"
      description="Billing lives in the Forgeron Cloud console, with its billing profile."
      holds={["The plan and the monthly cap", "Invoices, month by month"]}
    />
  );
}

export const settingsbillingPage = page(
  { name: "settings-billing", path: "/settings/billing", title: "Billing", access: "read" },
  SettingsBilling,
);
