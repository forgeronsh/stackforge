// The first page a member sees: a greeting, the apps they may open, and what waits for them there.
// The lists come from the runtime and follow the person's access: an app no team of theirs was
// given is not there.
import { page } from "@stackforge/sdk";
import { useLauncher, useNotifications, type Launcher } from "@stackforge/sdk/pages";
import { AppTiles } from "@stackforge/ui/blocks/app-tiles";
import { Blueprint } from "@stackforge/ui/blueprint";
import { appsOf } from "@stackforge/ui/frame";
import { Skeleton } from "@stackforge/ui/skeleton";

import { greeting } from "../../../../shared/ui/account.ts";
import { HubFrame, NoMembers } from "../../../../shared/ui/frame.tsx";
import { toneOf } from "../../../../shared/ui/places.ts";
import { useWaitingWithToasts, WaitingList } from "../../../../shared/ui/waiting-list.tsx";
import { sentenceOf } from "../../../../shared/ui/waiting.ts";

function Welcome(props: { launcher: Launcher | undefined }) {
  const { launcher } = props;
  const waiting = useWaitingWithToasts();
  const { items } = waiting;
  const first = (launcher?.person.name ?? "").split(/\s+/)[0];
  const hello = greeting(new Date().getHours());
  const none = launcher?.apps.length === 0;
  const count = (app: string) => items?.filter((item) => item.app === app).length ?? 0;
  return (
    <>
      <header className="hub-hero">
        {launcher ? (
          <h1>{first ? `${hello}, ${first}` : hello}.</h1>
        ) : (
          <Skeleton width={320} height={30} />
        )}
        {none ? null : items === undefined && !waiting.error ? (
          <Skeleton width={180} height={14} />
        ) : (
          <p>{items ? sentenceOf(items, Date.now() / 1000) : "Pick an app to start."}</p>
        )}
      </header>
      {none ? (
        <div className="fg-ap-empty">
          <Blueprint scene="tray" />
          <b>No app is open to you yet</b>
          <p>An admin of {launcher.organization.name} opens apps to your teams.</p>
        </div>
      ) : (
        <AppTiles
          loading={launcher === undefined}
          apps={
            launcher
              ? appsOf(launcher).map((app) => ({
                  ...app,
                  tone: toneOf(app.id),
                  waiting: count(app.id),
                }))
              : []
          }
          allHref="/apps"
        />
      )}
      {none ? null : <WaitingList state={waiting} />}
    </>
  );
}

function Home() {
  const launcher = useLauncher();
  const notifications = useNotifications();
  if (launcher === null) return <NoMembers />;
  return (
    <HubFrame launcher={launcher} notifications={notifications} grain>
      <Welcome launcher={launcher} />
    </HubFrame>
  );
}

export const home = page({ name: "home", path: "/", title: "Hub", access: "read" }, Home);
