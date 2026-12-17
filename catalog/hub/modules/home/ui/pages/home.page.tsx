// The first page a member sees: the apps they may open, each with its one line. The list comes
// from the runtime and follows the person's access: an app no team of theirs was given is not
// there.
import { Blueprint } from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { AppMark, Link, loadLauncher, type Launcher } from "@stackforge/sdk/pages";
import { useEffect, useState } from "react";

import { greeting } from "../../../../shared/ui/account.ts";
import { Assistants } from "../../../../shared/ui/assistants.tsx";
import { Frame, Loading } from "../../../../shared/ui/frame.tsx";

function useLauncher(): Launcher | null | undefined {
  const [launcher, setLauncher] = useState<Launcher | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void loadLauncher().then((data) => {
      if (live) setLauncher(data);
    });
    return () => {
      live = false;
    };
  }, []);
  return launcher;
}

function Home() {
  const launcher = useLauncher();
  if (launcher === undefined) {
    return (
      <Frame title="Hub">
        <Loading />
      </Frame>
    );
  }
  if (launcher === null) {
    return (
      <Frame title="Hub">
        <div className="hb-empty">
          <Blueprint scene="lost" />
          <b>The hub lists the apps of an Organization</b>
          <span>Members see it once they sign in to a server; there is none in development.</span>
        </div>
      </Frame>
    );
  }
  const first = (launcher.person.name ?? "").split(/\s+/)[0];
  const hello = greeting(new Date().getHours());
  return (
    <Frame
      title={first ? `${hello}, ${first}` : hello}
      lead={
        <>
          {launcher.organization.name} · <Link to="/account">Your account</Link>
        </>
      }
    >
      <h2 className="hb-section">Your apps</h2>
      {launcher.apps.length === 0 ? (
        <div className="hb-empty">
          <Blueprint scene="tray" />
          <b>No app is open to you yet</b>
          <span>An admin gives your teams access to apps; they show here once given.</span>
        </div>
      ) : (
        <nav className="hb-apps" aria-label="Your apps">
          {launcher.apps.map((app) => (
            <a key={app.id} href={app.url} className="hb-app">
              <AppMark app={app} size={40} />
              <div>
                <b>{app.name}</b>
                {app.summary ? <span>{app.summary}</span> : null}
              </div>
            </a>
          ))}
        </nav>
      )}
      {launcher.mcp && launcher.apps.length > 0 ? <Assistants mcp={launcher.mcp} /> : null}
    </Frame>
  );
}

export const home = page({ name: "home", path: "/", title: "Hub", access: "read" }, Home);
