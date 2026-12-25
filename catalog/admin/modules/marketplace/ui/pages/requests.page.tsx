// Requests: the apps members ask for, one line per app, and on the right who asked and why.
import { ArrowLeft01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useAction, useParams } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { useState } from "react";

import {
  askTitle,
  asks,
  byMaker,
  marketSlug,
  momentOf,
  nameOf,
  plural,
  type Ask,
} from "../../../../shared/ui/org.ts";
import { Confirm, Mark, Part, Permissions, Row } from "../../../../shared/ui/parts.tsx";
import { Empty, NoteRow } from "../../../../shared/ui/patterns.tsx";
import { Administration, Page, useChange, useHere } from "../../../../shared/ui/shell.tsx";
import type { dismissRequests } from "../../actions/dismiss-requests.action.ts";

function Requests() {
  const { org } = useHere();
  const { id } = useParams<{ id?: string }>();
  const waiting = asks(org.market);
  const chosen = waiting.find((a) => marketSlug(a.app.app_id) === id);
  const open = chosen ?? waiting[0];
  if (!open)
    return (
      <Page title="Requests" layout="list">
        <Empty
          scene="done"
          title="No request waits"
          text="Members ask for an app from the Marketplace."
        />
      </Page>
    );
  return (
    <Page title="Requests" layout="inbox">
      <div className="ap-read" data-reading={chosen ? "" : undefined}>
        <div className="ap-read-l">
          {waiting.map((ask) => (
            <NoteRow
              key={ask.app.app_id}
              on={ask === open}
              who={nameOf(org, ask.people[0] ?? "")}
              title={askTitle(org, ask)}
              line={ask.notes.at(-1)?.note ?? "Without a note"}
              when={momentOf(ask.at)}
              onClick={() => navigate(`/requests/${marketSlug(ask.app.app_id)}`)}
            />
          ))}
        </div>
        <Reader key={open.app.app_id} ask={open} />
      </div>
    </Page>
  );
}

function Reader({ ask }: { ask: Ask }) {
  const { org } = useHere();
  const change = useChange();
  const dismiss = useAction<typeof dismissRequests>("marketplace.dismiss");
  const [declining, setDeclining] = useState(false);
  const { app } = ask;
  const slug = marketSlug(app.app_id);
  const back = () => navigate("/requests");
  return (
    <article className="ap-read-r">
      <div className="ap-bar">
        <IconButton
          icon={ArrowLeft01Icon}
          label="Back to the list"
          className="ap-only-phone"
          onClick={back}
        />
        <span className="ad-name">
          <Mark app={app} />
          <b>{app.name}</b>
        </span>
        <span className="ap-end">
          <Button variant="ghost" onClick={() => setDeclining(true)}>
            Decline
          </Button>
          <Button variant="primary" onClick={() => navigate(`/marketplace/${slug}?install=1`)}>
            Review and install
          </Button>
        </span>
      </div>
      <div className="ap-d">
        <div className="ap-d-col">
          <h2 className="ap-title">{askTitle(org, ask)}</h2>
          <Part title={plural(ask.people.length, "request")}>
            {ask.people.map((person) => {
              const note = ask.notes.find((n) => n.person === person)?.note;
              return (
                <Row
                  key={person}
                  mark={<Avatar name={nameOf(org, person)} size={24} />}
                  title={nameOf(org, person)}
                  text={note ?? "Without a note"}
                  onClick={() => navigate(`/members/${person}`)}
                />
              );
            })}
          </Part>
          <Part title="About the app">
            <p className="ad-q">
              {app.summary} Made by {byMaker(app.app_id)}.
            </p>
          </Part>
          {app.permissions.length ? (
            <Part title="It will be able to">
              <Permissions list={app.permissions} />
            </Part>
          ) : null}
        </div>
      </div>
      {declining ? (
        <Confirm
          title={`Decline ${app.name}?`}
          text={`${plural(ask.people.length, "request")} will leave this list. The app stays in the Marketplace, and people can ask again.`}
          action="Decline"
          onClose={() => setDeclining(false)}
          onDone={() => {
            setDeclining(false);
            void change(
              () => dismiss.run({ app: app.app_id }),
              `The requests for ${app.name} are declined`,
            ).then((done) => {
              if (done) back();
            });
          }}
        />
      ) : null}
    </article>
  );
}

const RequestsPage = () => (
  <Administration title="Requests">
    <Requests />
  </Administration>
);
export const requestsPage = page(
  { name: "requests", path: "/requests", title: "Requests", access: "read" },
  RequestsPage,
);
export const requestPage = page(
  { name: "request", path: "/requests/:id", title: "Requests", access: "read" },
  RequestsPage,
);
