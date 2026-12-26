// What happened in the person's apps: the same list as the bell, whole, by app.
import { page } from "@stackforge/sdk";
import { useLauncher, useNotifications, type NotificationGroup } from "@stackforge/sdk/pages";
import { NotificationList } from "@stackforge/ui/blocks/workspace-notifications";
import { Blueprint } from "@stackforge/ui/blueprint";
import { Button } from "@stackforge/ui/button";
import { noteOf } from "@stackforge/ui/frame";
import { Skeleton } from "@stackforge/ui/skeleton";
import { Pills } from "@stackforge/ui/trame-marks";
import { useState } from "react";

import { Head, HubFrame, NoMembers } from "../../../../shared/ui/frame.tsx";

const isToday = (group: NotificationGroup, now: Date) =>
  new Date(group.latest.created * 1000).toDateString() === now.toDateString();

function Notifications() {
  const launcher = useLauncher();
  const state = useNotifications();
  const [show, setShow] = useState("all");
  if (launcher === null) return <NoMembers />;
  const { groups, unread, error, more, read } = state;
  const now = new Date();
  const senders = new Map(groups?.map(({ latest }) => [latest.app, latest.appName]));
  const shown = groups?.filter(
    ({ latest }) => show === "all" || (show === "unread" ? !latest.read : latest.app === show),
  );
  const parts = [
    { title: "Today", rows: shown?.filter((g) => isToday(g, now)) ?? [] },
    { title: "Earlier", rows: shown?.filter((g) => !isToday(g, now)) ?? [] },
  ];
  return (
    <HubFrame launcher={launcher} notifications={state}>
      <Head title="Notifications">
        {unread > 0 ? (
          <Button variant="ghost" onClick={() => read("all")}>
            Mark all read
          </Button>
        ) : null}
      </Head>
      {groups?.length ? (
        <Pills
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: "all", label: "All" },
            { value: "unread", label: "Unread" },
            ...[...senders].map(([value, label]) => ({ value, label })),
          ]}
        />
      ) : null}
      {parts.map(({ title, rows }) =>
        rows.length ? (
          <section key={title} className="hub-notes">
            <h2 className="hub-h">{title}</h2>
            <NotificationList
              notifications={rows.map((group) => noteOf(group, now.getTime() / 1000))}
              onOpen={(note) => {
                const group = rows.find((g) => String(g.latest.id) === note.id);
                if (group && !group.latest.read) read(group.ids);
              }}
            />
          </section>
        ) : null,
      )}
      {shown === undefined && !error ? (
        <ul className="hub-list" aria-busy="true">
          {[220, 280, 180].map((width) => (
            <li key={width} className="hub-app">
              <Skeleton width={24} height={24} />
              <Skeleton width={width} height={12} />
            </li>
          ))}
        </ul>
      ) : null}
      {error && groups === undefined ? (
        <div className="fg-ap-empty">
          <Blueprint scene="lost" />
          <b>The list could not load</b>
          <p>Your apps still work. It is read again in a moment.</p>
        </div>
      ) : null}
      {shown?.length === 0 ? (
        <div className="fg-ap-empty">
          <Blueprint scene="done" />
          <b>{groups?.length ? "You have read everything" : "Nothing yet"}</b>
          <p>New ones show here and behind the bell.</p>
        </div>
      ) : null}
      {more ? (
        <Button variant="ghost" className="hub-more" onClick={more}>
          Show older ones
        </Button>
      ) : null}
    </HubFrame>
  );
}

export const notifications = page(
  { name: "notifications", path: "/notifications", title: "Notifications", access: "read" },
  Notifications,
);
