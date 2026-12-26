// What People publishes for the other apps of the Organization, Requests first. Each name is a
// contract: a release that changes it is refused while an installed app still calls the old one.
import { bridge } from "@stackforge/sdk";

export const peopleBridge = bridge({
  major: 1,
  provides: {
    "manager-of": { action: "directory.managerOf", version: "1.0.0" },
    "time-off-get": { action: "timeoff.get", version: "1.0.0" },
    "time-off-decide": { action: "timeoff.decide", version: "1.0.0" },
  },
});
