// Hub: what a member of the Organization opens first, at the Organization's own address. The apps they may use,
// and their account (profile, sessions). Its data is the runtime's own (`/_sf/launcher` and
// `/_sf/account`), read with the person's session: the hub holds no data of its own.
import { app } from "@stackforge/sdk";

export default app({
  id: "forgeron.hub",
  name: "Hub",
  summary: "Your apps and your account, in one place.",
  icon: "assets/icon.svg",
  modules: ["home"],
  interfaces: ["web"],
  permissions: {
    "system.address": {
      level: "system",
      why: "The hub is what a member opens first: the Organization's own address.",
      targets: ["/"],
    },
  },
  access: {
    profiles: {
      member: { label: "Member", levels: ["read"], default: true },
    },
  },
});
