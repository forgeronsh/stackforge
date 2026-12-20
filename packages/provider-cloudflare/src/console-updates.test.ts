import { describe, expect, it } from "vitest";
import { HostingPage } from "./console-hosting.tsx";
import { doc } from "./console-ui.tsx";
import { UpdatesPage, waitingForApproval } from "./console-updates.tsx";

const apps = [
  { app: "tasks", version: "1.2.0", live: true, pending: false },
  { app: "crm", version: "0.3.0", live: true, pending: true },
  { app: "wiki", version: null, live: false, pending: false },
];

describe("updates page", () => {
  it("lists the apps that wait for an admin", () => {
    expect(waitingForApproval(apps).map((a) => a.app)).toEqual(["crm"]);
  });
  it("says what each app waits for, and links to Administration", () => {
    const html = doc(UpdatesPage({ apps, adminUrl: "https://acme.forgeron.sh/admin/" }));
    expect(html).toContain("1 app waits");
    expect(html).toContain("Waiting for approval");
    expect(html).toContain("Waiting for a version");
    expect(html).toContain("Up to date");
    expect(html).toContain("https://acme.forgeron.sh/admin/");
  });
  it("draws an empty state without apps", () => {
    expect(doc(UpdatesPage({ apps: [], adminUrl: null }))).toContain("No app yet");
  });
});

describe("hosting page", () => {
  it("says where the server is and that Europe is a guarantee", () => {
    const html = doc(HostingPage({ region: "eu" }));
    expect(html).toContain("Europe");
    expect(html).toContain("Kept inside it");
    expect(html).toContain("No limit enforced yet");
  });
});
