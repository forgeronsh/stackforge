// What Orders opens to the other apps of the Organization. Each name is a contract.
import { bridge } from "@stackforge/sdk";

export const ordersBridge = bridge({
  major: 1,
  provides: {
    "order-placed": { event: "order.placed", version: "1.0.0" },
    // A job of another app may call it, with nobody signed in behind: it gets this action alone.
    "mark-ready": { action: "orders.markReady", version: "1.0.0", unattended: true },
  },
});
