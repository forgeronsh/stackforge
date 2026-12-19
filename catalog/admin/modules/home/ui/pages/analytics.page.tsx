// Analytics: who uses the apps of the Organization, and how. Nothing behind it yet, so the page says so.
import { page } from "@stackforge/sdk";

import { Pending } from "../../../../shared/ui/pending.tsx";

function Analytics() {
  return (
    <Pending
      title="Analytics"
      sub="Who uses the apps of the Organization, and how."
      scene="search"
      now="Nothing measured yet"
      description="Analytics start once the apps run online and members use them."
      holds={[
        "Active members per day and per app",
        "The actions used most, and the ones that fail",
        "Adoption of each app by team",
      ]}
    />
  );
}

export const analyticsPage = page(
  { name: "analytics", path: "/analytics", title: "Analytics", access: "read" },
  Analytics,
);
