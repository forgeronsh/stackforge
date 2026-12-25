import { module } from "@stackforge/sdk";

export default module({
  name: "home",
  description: "The overview of the Organization: what waits for an admin and what changed.",
  uses: ["people", "apps", "audit", "marketplace"],
});
