// Settings, General: the Organization's name and where its people go. Its name and address are
// set in the Forgeron Cloud console; this page reads them.
import { Badge } from "@stackforge/ui/badge";
import { page } from "@stackforge/sdk";
import { useLauncher } from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

import { Head, Shell } from "../../../../shared/ui/shell.tsx";

function General() {
  const launcher = useLauncher();
  const rows: Array<[string, ReactNode]> = [
    ["Name", launcher?.organization.name ?? "Unknown"],
    [
      "Hub",
      launcher?.hub ? (
        <span className="fg-mono">{new URL(launcher.hub).host}</span>
      ) : (
        "Not installed"
      ),
    ],
    ["Apps", String(launcher?.apps.length ?? 0)],
    ["Your teams", launcher?.person.teams.map((t) => t.name).join(", ") || "None"],
  ];
  return (
    <Shell title="General">
      <Head title="General" sub="The Organization's name and where its people go." />
      <div className="fg-slab fg-ws-card">
        {rows.map(([label, value]) => (
          <span key={label} className="fg-b-row">
            <span className="fg-faint" style={{ width: 140 }}>
              {label}
            </span>
            <span>{value}</span>
          </span>
        ))}
      </div>
      <div className="fg-slab fg-ws-card">
        <span className="fg-b-row">
          <b>Name and address</b>
          <span className="fg-sp">
            <Badge variant="outline">Forgeron Cloud</Badge>
          </span>
        </span>
        <p className="fg-muted">
          The name, the address and the sign-in methods of the Organization are set in the Forgeron
          Cloud console, under its Settings.
        </p>
      </div>
    </Shell>
  );
}

export const settingsGeneralPage = page(
  { name: "settings-general", path: "/settings", title: "General", access: "read" },
  General,
);
