// Settings, General: the Organization's name and where its people go. Its name and address are
// set in the Forgeron Cloud console; this page reads them.
import { Badge } from "@stackforge/ui/badge";
import { page } from "@stackforge/sdk";
import { useLauncher } from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

import { Head, Section, Shell } from "../../../../shared/ui/shell.tsx";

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
      <div className="adm-list">
        {rows.map(([label, value]) => (
          <div key={label} className="adm-row">
            <span className="fg-faint adm-label">{label}</span>
            <span>{value}</span>
          </div>
        ))}
      </div>
      <Section title="Name and address" aside={<Badge variant="outline">Forgeron Cloud</Badge>}>
        <p className="fg-muted adm-note">
          The name, the address and the sign-in methods of the Organization are set in the Forgeron
          Cloud console, under its Settings.
        </p>
      </Section>
    </Shell>
  );
}

export const settingsGeneralPage = page(
  { name: "settings-general", path: "/settings", title: "General", access: "read" },
  General,
);
