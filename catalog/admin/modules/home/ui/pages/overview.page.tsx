// Overview: what waits for an admin first, then the Organization in four figures and what changed.
import { ArrowRight01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { Link, navigate, useQuery } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { useState } from "react";

import { actorName, sentence } from "../../../../shared/ui/audit-words.ts";
import {
  active,
  askTitle,
  asks,
  dayOf,
  givenApps,
  isAdmin,
  marketSlug,
  momentOf,
  nameOf,
  namesOf,
  plural,
} from "../../../../shared/ui/org.ts";
import { AddButton, Block, Mark, Row } from "../../../../shared/ui/parts.tsx";
import { Empty } from "../../../../shared/ui/patterns.tsx";
import { permissionWords } from "../../../../shared/ui/permission-words.ts";
import { Administration, Page, useHere } from "../../../../shared/ui/shell.tsx";
import type { getOverview } from "../../../apps/index.ts";
import type { searchAudit } from "../../../audit/index.ts";
import { Invite } from "../../../../shared/ui/invite.tsx";

const DAY_MS = 86_400_000;
/** An invitation that ends this soon is worth a word. */
const SOON_DAYS = 2;
/** The most the log gives in one read: past it the figure says "or more". */
const MOST = 200;

function Overview() {
  const { org } = useHere();
  const [inviting, setInviting] = useState(false);
  const states = useQuery<typeof getOverview>("apps.overview", {});
  const refused = useQuery<typeof searchAudit>("audit.search", { decision: "deny", limit: MOST });
  const recent = useQuery<typeof searchAudit>("audit.search", { changes: true, limit: 6 });
  const waiting = asks(org.market);
  const updates = org.apps.filter((a) => a.waiting);
  const late = org.invitations.filter(
    (i) => Date.parse(i.expires_at) - Date.now() < SOON_DAYS * DAY_MS,
  );
  const people = active(org);
  const today = refused.data?.events.filter((e) => dayOf(e.at) === "Today").length;
  const open = <Icon icon={ArrowRight01Icon} size={12} variant="mono" className="fg-faint" />;
  const figures: Array<[label: string, value: string, about: string, to: string]> = [
    ["Members", String(people.length), plural(people.filter(isAdmin).length, "admin"), "/members"],
    [
      "Invitations",
      String(org.invitations.length),
      org.invitations.length ? "Not answered yet" : "All answered",
      "/members",
    ],
    [
      "Apps",
      String(givenApps(org).length),
      updates.length ? plural(updates.length, "update waits", "updates wait") : "All up to date",
      "/apps",
    ],
    [
      "Refused today",
      today === undefined ? "–" : today === MOST ? `${MOST}+` : String(today),
      "Tried without the right",
      "/audit?view=refused",
    ],
  ];
  return (
    <Page
      title="Overview"
      action={<AddButton onClick={() => setInviting(true)}>Invite people</AddButton>}
    >
      <Block title="To review">
        {waiting.map((ask) => (
          <Row
            key={ask.app.app_id}
            mark={<Mark app={ask.app} size={24} />}
            title={askTitle(org, ask)}
            text={ask.notes.at(-1)?.note}
            end={
              <>
                <small>{momentOf(ask.at)}</small>
                {open}
              </>
            }
            onClick={() => navigate(`/requests/${marketSlug(ask.app.app_id)}`)}
          />
        ))}
        {updates.map((app) => {
          const next = states.data?.find((s) => s.app === app.id)?.waiting;
          return (
            <Row
              key={app.id}
              mark={<Mark app={app} size={24} />}
              title={
                next
                  ? `${app.name} ${next.version} asks for ${next.added.length === 1 ? "a new right" : plural(next.added.length, "new right")}`
                  : `A new version of ${app.name} waits for you`
              }
              text={next?.added.map(permissionWords).join(", ")}
              end={open}
              onClick={() => navigate(`/apps/${app.id}/versions`)}
            />
          );
        })}
        {late.map((i) => (
          <Row
            key={i.id}
            mark={<Avatar name={i.email} size={24} />}
            title={`The invitation of ${i.email} ends soon`}
            text={i.invited_by ? `Sent by ${nameOf(org, i.invited_by)}` : null}
            end={open}
            onClick={() => navigate(`/members/${i.id}`)}
          />
        ))}
        {waiting.length + updates.length + late.length === 0 ? (
          <Empty
            scene="done"
            title="Nothing waits for you"
            text="Requests and new versions show up here."
          />
        ) : null}
      </Block>
      <div className="ad-figures">
        {figures.map(([label, value, about, to]) => (
          <Link key={label} to={to}>
            <span>{label}</span>
            <b>{value}</b>
            <small>{about}</small>
          </Link>
        ))}
      </div>
      {recent.data?.events.length ? (
        <Block
          title="Changed recently"
          end={
            <Button variant="ghost" size="sm" onClick={() => navigate("/audit")}>
              See everything
            </Button>
          }
        >
          {recent.data.events.map((e) => {
            const who = actorName(e, namesOf(org));
            return (
              <Row
                key={e.hash}
                mark={<Avatar name={who} size={24} />}
                title={
                  <span className="ad-say">
                    {who} <span>{sentence(e, namesOf(org))}</span>
                  </span>
                }
                end={<small>{momentOf(e.at)}</small>}
              />
            );
          })}
        </Block>
      ) : null}
      {inviting ? <Invite onClose={() => setInviting(false)} /> : null}
    </Page>
  );
}

export const overviewPage = page(
  { name: "overview", path: "/", title: "Overview", access: "read" },
  () => (
    <Administration title="Overview">
      <Overview />
    </Administration>
  ),
);
