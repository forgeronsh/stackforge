import { app } from "@stackforge/sdk";

export default app({
  id: "lea.hello",
  name: "Hello",
  summary: "Keep a list of tasks.",
  modules: ["tasks"],
  interfaces: ["web", "api", "cli"],
  access: {
    levels: {},
    profiles: { member: { levels: ["read", "write"], default: true } },
  },
  permissions: {},
});
