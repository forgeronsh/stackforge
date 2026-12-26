// The settings of People: the rules of time off, the teams, the checklists, and who sees what.
import { page } from "@stackforge/sdk";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { useState } from "react";

import { hrOnly } from "../../../../shared/ui/hr-only.tsx";
import { Page } from "../../../../shared/ui/shell.tsx";
import { inPeople } from "../../../../shared/ui/in-people.tsx";
import { useData } from "../../../../shared/ui/store.tsx";
import type { listChecklists } from "../../queries/list-checklists.query.ts";
import { ChecklistDialog, type Checklist } from "../checklist-dialog.tsx";
import { RulesSettings } from "../../../../shared/ui/rules-settings.tsx";
import { Section, Setting } from "../../../../shared/ui/settings-parts.tsx";
import { TeamsSettings } from "../../../../shared/ui/teams-settings.tsx";

function Settings() {
  return (
    <Page title="Settings" className="pp-scrollpage">
      <div className="fg-ap-col">
        <RulesSettings />
        <TeamsSettings />
        <Checklists />
        <Sight />
      </div>
    </Page>
  );
}

function Checklists() {
  const list = useData<typeof listChecklists>("journeys.checklists", {}).data ?? [];
  const [open, setOpen] = useState<(Omit<Checklist, "id"> & { id?: string }) | null>(null);
  const fresh = (kind: Checklist["kind"]) => setOpen({ kind, name: "", steps: [] });
  return (
    <Section
      title="Checklists"
      end={
        <>
          <Button size="sm" variant="ghost" onClick={() => fresh("arrival")}>
            New arrival list
          </Button>
          <Button size="sm" variant="ghost" onClick={() => fresh("departure")}>
            New departure list
          </Button>
        </>
      }
    >
      {list.map((checklist) => (
        <Setting
          key={checklist.id}
          title={checklist.name}
          text={`${checklist.kind === "arrival" ? "Someone arrives" : "Someone leaves"}, ${checklist.steps.length} steps`}
        >
          <Button size="sm" onClick={() => setOpen(checklist)}>
            Edit
          </Button>
        </Setting>
      ))}
      {open ? <ChecklistDialog of={open} onClose={() => setOpen(null)} /> : null}
    </Section>
  );
}

/** What nobody can change, said where one looks for it. */
function Sight() {
  const always = <Badge variant="outline">Always so</Badge>;
  return (
    <Section title="Who sees what">
      <Setting title="Birthdays" text="Everyone, for those who wrote theirs. Never the year">
        {always}
      </Setting>
      <Setting title="Why someone is away" text="Managers and HR. The others see “Away”">
        {always}
      </Setting>
      <Setting title="Sick leave and certificates" text="The person and HR. Never an assistant">
        {always}
      </Setting>
      <Setting title="Contracts and changes" text="The person, their managers and HR">
        {always}
      </Setting>
      <Setting title="Personal documents" text="The person and HR. Never an assistant">
        {always}
      </Setting>
    </Section>
  );
}

export const settingsPage = page(
  { name: "settings", path: "/settings", title: "Settings", access: "hr" },
  inPeople(hrOnly("Settings", Settings)),
);
