// The first page a member sees: a greeting and the apps they may open. The list comes from the
// runtime and follows the person's access: an app no team of theirs was given is not there.
import { page } from "@stackforge/sdk";
import { useLauncher, useNotifications } from "@stackforge/sdk/pages";
import { AppTiles } from "@stackforge/ui/blocks/app-tiles";
import { Blueprint } from "@stackforge/ui/blueprint";
import { appsOf } from "@stackforge/ui/frame";
import { Skeleton } from "@stackforge/ui/skeleton";

import { greeting } from "../../../../shared/ui/account.ts";
import { HubFrame, NoMembers } from "../../../../shared/ui/frame.tsx";
import { toneOf } from "../../../../shared/ui/places.ts";

function Home() {
  const launcher = useLauncher();
  const notifications = useNotifications();
  if (launcher === null) return <NoMembers />;
  const first = (launcher?.person.name ?? "").split(/\s+/)[0];
  const hello = greeting(new Date().getHours());
  const none = launcher?.apps.length === 0;
  return (
    <HubFrame launcher={launcher} notifications={notifications} grain>
      <header className="hub-hero">
        {launcher ? (
          <>
            <h1>{first ? `${hello}, ${first}` : hello}.</h1>
            {none ? null : <p>Pick an app to start.</p>}
          </>
        ) : (
          <>
            <Skeleton width={320} height={30} />
            <Skeleton width={180} height={14} />
          </>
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
          apps={launcher ? appsOf(launcher).map((app) => ({ ...app, tone: toneOf(app.id) })) : []}
          allHref="/apps"
        />
      )}
    </HubFrame>
  );
}

export const home = page({ name: "home", path: "/", title: "Hub", access: "read" }, Home);
