// A person beside the list: who they are, how to reach them, their team.
import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  Call02Icon,
  Cancel01Icon,
  LinkSquare02Icon,
  Mail01Icon,
} from "@forgeron/icons";
import { navigate } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { SidePanel } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";

import { Face, Row, Status } from "../../../shared/ui/parts.tsx";
import { useApp, type Entry } from "../../../shared/ui/store.tsx";
import { role } from "../../../shared/ui/words.ts";
import { PersonFacts } from "./person-facts.tsx";

export function PersonPanel(props: {
  of: Entry;
  onSee: (id: string | null) => void;
  onMove: (step: 1 | -1) => void;
}) {
  const app = useApp();
  const { of, onSee, onMove } = props;
  const team = app.reports(of.id);
  return (
    <SidePanel
      label={of.name}
      onClose={() => onSee(null)}
      bar={
        <>
          <Status of={of} />
          <span className="fg-ap-end">
            <span className="fg-ap-not-phone">
              <IconButton
                icon={ArrowUp01Icon}
                size="sm"
                label="Previous (K)"
                onClick={() => onMove(-1)}
              />
              <IconButton
                icon={ArrowDown01Icon}
                size="sm"
                label="Next (J)"
                onClick={() => onMove(1)}
              />
            </span>
            <IconButton
              icon={LinkSquare02Icon}
              size="sm"
              label="Open the profile"
              onClick={() => navigate(`/people/${of.id}`)}
            />
            <IconButton
              icon={Cancel01Icon}
              size="sm"
              label="Close (Esc)"
              onClick={() => onSee(null)}
            />
          </span>
        </>
      }
    >
      <div className="pp-who">
        <Avatar name={of.name} size={44} />
        <div>
          <h2 className="fg-ap-title">{of.name}</h2>
          <p className="fg-muted">{role(of.title, app.team(of.teamId))}</p>
        </div>
      </div>
      {of.about ? <p className="fg-ap-desc">{of.about}</p> : null}
      {of.email || of.phone ? (
        <div className="fg-mline">
          {of.email ? (
            <Button size="sm" href={`mailto:${of.email}`}>
              <Icon icon={Mail01Icon} size={12} variant="mono" />
              Email
            </Button>
          ) : null}
          {of.phone ? (
            <Button size="sm" href={`tel:${of.phone.replaceAll(" ", "")}`}>
              <Icon icon={Call02Icon} size={12} variant="mono" />
              Call
            </Button>
          ) : null}
        </div>
      ) : null}
      <PersonFacts of={of} onSee={onSee} />
      {team.length > 0 ? (
        <div className="fg-ap-sec">
          <div className="fg-ap-sec-h">
            Team <span className="fg-faint">{team.length}</span>
          </div>
          {team.map((person) => (
            <Row
              key={person.id}
              lead={<Face id={person.id} />}
              title={person.name}
              note={person.title}
              onClick={() => onSee(person.id)}
              end={<Status of={person} />}
            />
          ))}
        </div>
      ) : null}
    </SidePanel>
  );
}
