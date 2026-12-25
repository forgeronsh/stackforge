import { module } from "@stackforge/sdk";

export default module({
  name: "inbox",
  description: "What waits for each person: pages to read, to check or to approve, and mentions.",
  uses: ["pages", "readings", "comments"],
});
