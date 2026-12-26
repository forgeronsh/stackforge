// Giving access: an app to a team, a person or everyone, from the app; or one more app to a
// person, from the person. For good, or for a time.
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Combobox } from "@stackforge/ui/combobox";
import { Dialog } from "@stackforge/ui/dialog";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useState } from "react";

import { useSetAccess } from "./access.ts";
import {
  EVERYONE,
  active,
  dayIn,
  firstName,
  givenApps,
  grantFrom,
  grantOf,
  levelWords,
  levelsOf,
  personName,
  rolesOf,
  standsFor,
  type AppView,
  type PersonView,
} from "./org.ts";
import { Mark } from "./parts.tsx";
import { useHere } from "./shell.tsx";

const DAY_MS = 86_400_000;
const TIMES = [
  { value: "0", label: "For good" },
  { value: "7", label: "One week" },
  { value: "30", label: "One month" },
  { value: "90", label: "Three months" },
];
const firstRole = (app: AppView | undefined) => {
  const roles = app ? rolesOf(app) : [];
  const role = roles.find((r) => r.default) ?? roles[0];
  return role ? `role:${role.name}` : "all";
};

export function GiveAccess(
  props: { onClose: () => void } & ({ app: AppView } | { person: PersonView }),
) {
  const { org } = useHere();
  const setAccess = useSetAccess();
  const { onClose } = props;
  const person = "person" in props ? props.person : null;
  const [picked, setPicked] = useState<string | null>(null);
  const app = "app" in props ? props.app : org.apps.find((a) => a.id === picked);
  const subject = person ? `person:${person.id}` : picked;
  const [role, setRole] = useState(() => firstRole(app));
  const [time, setTime] = useState("0");
  const days = Number(time);
  const until = days ? new Date(Date.now() + days * DAY_MS).toISOString() : undefined;

  const options = person
    ? givenApps(org)
        .filter((a) => !grantOf(a, `person:${person.id}`))
        .map((a) => ({ value: a.id, label: a.name, glyph: <Mark app={a} size={16} /> }))
    : [
        { value: EVERYONE, label: "Everyone", hint: String(active(org).length) },
        ...org.teams.map((t) => ({
          value: `team:${t.id}`,
          label: t.name,
          hint: String(standsFor(org, `team:${t.id}`).length),
        })),
        ...active(org).map((p) => ({
          value: `person:${p.id}`,
          label: personName(p),
          glyph: <Avatar name={personName(p)} size={16} />,
        })),
      ].filter((o) => app && !grantOf(app, o.value));
  const give = async () => {
    if (app && subject && (await setAccess(app, subject, grantFrom(role), until))) onClose();
  };
  return (
    <Dialog
      title={
        "app" in props
          ? `Give access to ${props.app.name}`
          : `Give ${firstName(props.person)} an app`
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!app || !subject} onClick={() => void give()}>
            Give access
          </Button>
        </>
      }
    >
      <div className="ad-form">
        <div className="fg-field">
          <span className="fg-field-label">{person ? "App" : "Who"}</span>
          <Combobox
            label={person ? "App" : "Who"}
            placeholder={person ? "Search an app" : "Search a team or a person"}
            emptyText={person ? "No other app" : "Nobody else"}
            options={options}
            value={picked}
            onChange={(next) => {
              setPicked(next);
              // Each app has its own roles.
              if (person) setRole(firstRole(org.apps.find((a) => a.id === next)));
            }}
          />
        </div>
        {app ? (
          <>
            <div className="ad-cols">
              <SelectMenu
                label="Role"
                showLabel
                value={role}
                onChange={(v) => v && setRole(v)}
                options={[
                  ...rolesOf(app).map((r) => ({ value: `role:${r.name}`, label: r.label })),
                  { value: "all", label: "Full access" },
                ]}
              />
              <SelectMenu
                label="For how long"
                showLabel
                value={time}
                onChange={(v) => v && setTime(v)}
                options={TIMES}
              />
            </div>
            <p className="ad-q">
              {levelsOf(app, grantFrom(role)).map(levelWords).join(". ")}.
              {until ? ` Removed by itself on ${dayIn(until)}.` : ""}
            </p>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
