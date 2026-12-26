// What Tasks publishes for the other apps of the Organization. Each name is a contract: its
// hash (input, output, major) is computed at build, and a release that changes it is refused
// while an installed app still calls the old one.
import { bridge } from "@stackforge/sdk";

export const tasksBridge = bridge({
  major: 1,
  provides: {
    // What the search of the Organization runs here, as the person who searches.
    search: { action: "issues.find", version: "1.0.0" },
    "file-issue": { action: "issues.file", version: "1.0.0" },
    "list-teams": { action: "teams.fileable", version: "1.0.0" },
    "issue-states": { action: "issues.states", version: "1.0.0" },
  },
});
