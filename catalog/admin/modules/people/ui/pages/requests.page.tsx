// Access requests: what members ask for (an app, a role in an app), for an admin to agree or not.
// Nothing asks yet, so the page says so.
import { page } from "@stackforge/sdk";

import { Pending } from "../../../../shared/ui/pending.tsx";

function Requests() {
  return (
    <Pending
      title="Access requests"
      sub="What members ask for: an app, or a role in an app."
      scene="tray"
      now="No request"
      description="Members will ask for an app from the hub; their requests wait here for an admin."
      holds={[
        "Each request with who asks, for what, and why",
        "Agree for a time or for good, or refuse with a line",
      ]}
    />
  );
}

export const requestsPage = page(
  { name: "requests", path: "/requests", title: "Access requests", access: "read" },
  Requests,
);
