import { job } from "@stackforge/sdk";

export const nightly = job({ name: "nightly", cron: "0 2 * * *" }, async () => {});
