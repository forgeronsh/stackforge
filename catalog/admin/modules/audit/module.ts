import { module } from "@stackforge/sdk";

export default module({
  name: "audit",
  description: "The audit log of every app, by member, app and decision.",
  uses: ["people", "apps"],
});
