// How the desk answers, one place per subject. Everyone reads it; an admin changes it, except the
// saved replies and the labels, which belong to the whole team.
import { navigate, useParams } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { useState } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import { Frame } from "../../../shared/ui/frame.tsx";
import { Waiting } from "../../../shared/ui/parts.tsx";
import { useRead } from "../../../shared/ui/read.ts";
import { usePeople } from "../../../shared/ui/use-people.ts";
import { Views } from "../../../shared/ui/views.tsx";
import type { listRules } from "../queries/list-rules.query.ts";
import { Inboxes } from "./inboxes.tsx";
import { Labels } from "./labels.tsx";
import { Replies } from "./replies.tsx";
import { ReplyTimes } from "./reply-times.tsx";
import { Rules } from "./rules.tsx";

const SECTIONS = [
  { value: "inboxes", label: "Inboxes", add: "New inbox", admin: true },
  { value: "reply-times", label: "Reply times", add: null, admin: true },
  { value: "rules", label: "Rules", add: "New rule", admin: true },
  { value: "saved-replies", label: "Saved replies", add: "New reply", admin: false },
  { value: "labels", label: "Labels", add: "New label", admin: false },
] as const;
const PILLS = SECTIONS.map(({ value, label }) => ({ value, label }));

export function Settings() {
  const { section } = useParams<{ section?: string }>();
  const desk = useDesk();
  const [adding, setAdding] = useState(false);
  const { data: rules } = useRead<typeof listRules>("desk.rules", {});
  const people = usePeople(
    rules?.flatMap((r) => r.steps.map((s) => (s.do === "assign" ? s.personId : null))),
  );
  const here = SECTIONS.find((s) => s.value === section) ?? SECTIONS[0];
  const part = { adding, onAdded: () => setAdding(false) };
  return (
    <Frame
      people={people}
      title={
        <>
          <h1 className="hd-title">Settings</h1>
          <Views
            label="Settings"
            value={here.value}
            options={PILLS}
            onChange={(to) => navigate(`/settings/${to}`)}
          />
        </>
      }
      actions={
        here.add && (desk.admin || !here.admin) ? (
          <Button size="sm" onClick={() => setAdding(true)}>
            {here.add}
          </Button>
        ) : null
      }
    >
      {!desk.ready ? (
        <Waiting error={desk.error} />
      ) : (
        <div className="hd-page">
          {here.value === "inboxes" ? <Inboxes {...part} /> : null}
          {here.value === "reply-times" ? <ReplyTimes /> : null}
          {here.value === "rules" ? <Rules {...part} people={people} /> : null}
          {here.value === "saved-replies" ? <Replies {...part} /> : null}
          {here.value === "labels" ? <Labels {...part} /> : null}
        </div>
      )}
    </Frame>
  );
}
