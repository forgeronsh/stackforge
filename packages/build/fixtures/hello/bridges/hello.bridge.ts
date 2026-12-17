import { bridge } from "@stackforge/sdk";

export const helloBridge = bridge({
  major: 1,
  provides: { createTask: { action: "tasks.create", version: "1.0.0" } },
});
