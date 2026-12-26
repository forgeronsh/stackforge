// Every app the person may open, each with its line, and the way to the Marketplace for another.
import { Store01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { useLauncher, useNotifications } from "@stackforge/sdk/pages";
import { AppMark } from "@stackforge/ui/blocks/workspace";
import { Blueprint } from "@stackforge/ui/blueprint";
import { Button } from "@stackforge/ui/button";
import { appsOf } from "@stackforge/ui/frame";
import { Icon } from "@stackforge/ui/icon";
import { SearchBox } from "@stackforge/ui/identity";
import { Skeleton } from "@stackforge/ui/skeleton";
import { useState } from "react";

import { Head, HubFrame, NoMembers } from "../../../../shared/ui/frame.tsx";
import { findApps, marketplaceOf } from "../../../../shared/ui/places.ts";

function Apps() {
  const launcher = useLauncher();
  const notifications = useNotifications();
  const [text, setText] = useState("");
  if (launcher === null) return <NoMembers />;
  const found = launcher ? findApps(appsOf(launcher), text) : undefined;
  const marketplace = launcher ? marketplaceOf(launcher.apps) : null;
  const admin = launcher?.person.teams.some((team) => team.id === "admin") ?? false;
  return (
    <HubFrame launcher={launcher} notifications={notifications}>
      <Head title="All apps">
        <SearchBox
          placeholder="Find an app"
          aria-label="Find an app"
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
        />
        {marketplace ? (
          <Button href={marketplace}>
            <Icon icon={Store01Icon} size={12} variant="mono" />
            {admin ? "Marketplace" : "Ask for an app"}
          </Button>
        ) : null}
      </Head>
      {found?.length === 0 ? (
        <div className="fg-ap-empty">
          <Blueprint scene={text ? "search" : "tray"} />
          <b>{text ? `No app called “${text}”` : "No app is open to you yet"}</b>
          <p>
            {text
              ? "Check the spelling, or ask an admin to add it."
              : "An admin opens apps to your teams; they show here."}
          </p>
        </div>
      ) : (
        <section>
          <h2 className="hub-h">Open to you</h2>
          <ul className="hub-list" aria-busy={found === undefined}>
            {found?.map((app) => (
              <li key={app.id}>
                <a href={app.url} className="hub-app">
                  <AppMark app={app} size={36} />
                  <span className="hub-app-t">
                    <b>{app.name}</b>
                    {app.summary ? <span>{app.summary}</span> : null}
                  </span>
                </a>
              </li>
            )) ??
              [220, 280, 180].map((width) => (
                <li key={width} className="hub-app">
                  <Skeleton width={36} height={36} />
                  <Skeleton width={width} height={12} />
                </li>
              ))}
          </ul>
        </section>
      )}
    </HubFrame>
  );
}

export const apps = page({ name: "apps", path: "/apps", title: "All apps", access: "read" }, Apps);
