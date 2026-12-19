import { module } from "@stackforge/sdk";

export default module({
  name: "home",
  description:
    "The overview of the Organization, its analytics and consumption, and its settings pages.",
  uses: ["people", "apps", "audit"],
});
