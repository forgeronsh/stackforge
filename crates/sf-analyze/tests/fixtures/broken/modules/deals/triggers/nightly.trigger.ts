import { on, trigger } from "@stackforge/sdk";

export const nightly = trigger({ name: "nightly", on: on.cron("0 2 * * *") }, async () => {});
