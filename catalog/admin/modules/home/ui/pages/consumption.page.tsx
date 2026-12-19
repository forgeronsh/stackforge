// Consumption: what the Organization uses: compute, storage, AI. Nothing behind it yet, so the page says so.
import { page } from "@stackforge/sdk";

import { Pending } from "../../../../shared/ui/pending.tsx";

function Consumption() {
  return (
    <Pending
      title="Consumption"
      sub="What the Organization uses: compute, storage, AI."
      scene="tray"
      now="Nothing counted yet"
      description="Forgeron Cloud counts once the apps run online. Nothing is billed for now."
      holds={[
        "Requests and compute, by app",
        "Database and files, against the limits",
        "AI tokens by app, team and model, with a budget per team",
      ]}
    />
  );
}

export const consumptionPage = page(
  { name: "consumption", path: "/consumption", title: "Consumption", access: "read" },
  Consumption,
);
