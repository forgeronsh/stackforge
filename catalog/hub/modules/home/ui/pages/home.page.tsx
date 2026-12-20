// The first page a member sees: the apps they may open, each with its one line, and how to reach
// them from Claude. The list comes from the runtime and follows the person's access: an app no
// team of theirs was given is not there. The layout of the workspace prototype's hub.
import { AppMark } from "@stackforge/ui/blocks/workspace";
import { Badge } from "@stackforge/ui/badge";
import { Blueprint } from "@stackforge/ui/blueprint";
import { Count } from "@stackforge/ui/trame-marks";
import { page } from "@stackforge/sdk";
import { Link, useLauncher } from "@stackforge/sdk/pages";

import { greeting } from "../../../../shared/ui/account.ts";
import { Assistants } from "../../../../shared/ui/assistants.tsx";
import { HubFrame, Loading } from "../../../../shared/ui/frame.tsx";

const today = () =>
  new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function Home() {
  const launcher = useLauncher();
  if (launcher === undefined) return <Loading />;
  if (launcher === null) {
    return (
      <main className="fg-ws-hub">
        <div className="fg-slab fg-bempty">
          <Blueprint scene="lost" />
          <b>The hub lists the apps of an Organization</b>
          <p>Members see it once they sign in to a server; there is none in development.</p>
        </div>
      </main>
    );
  }
  // The Marketplace is a page of Administration, open to everyone: members ask for an app there.
  const admin = launcher.apps.find((a) => a.id === "admin");
  const marketplace = admin ? `${admin.url.replace(/\/$/, "")}/marketplace` : null;
  const first = (launcher.person.name ?? "").split(/\s+/)[0];
  const hello = greeting(new Date().getHours());
  return (
    <HubFrame launcher={launcher}>
      <div className="fg-ws-hello">
        <h1>{first ? `${hello}, ${first}` : hello}</h1>
        <p>
          {today()}. {launcher.organization.name} · <Link to="/account">Your account</Link>
        </p>
      </div>
      <section>
        <div className="fg-ws-sec">
          Your apps <Count value={launcher.apps.length} />
        </div>
        {launcher.apps.length === 0 ? (
          <div className="fg-slab fg-bempty">
            <Blueprint scene="tray" />
            <b>No app is open to you yet</b>
            <p>An admin gives your teams access to apps; they show here once given.</p>
          </div>
        ) : (
          <nav className="fg-ws-tiles" aria-label="Your apps">
            {launcher.apps.map((app) => (
              <a key={app.id} href={app.url} className="fg-ws-app-tile">
                <span className="fg-ws-tile-top">
                  <AppMark app={app} system={app.id === "admin"} />
                  {app.id === "admin" ? <Badge variant="outline">System app</Badge> : null}
                </span>
                <b>{app.name}</b>
                {app.summary ? <span className="fg-muted">{app.summary}</span> : null}
                <span className="fg-ws-tile-foot fg-faint fg-mono">{host(app.url)}</span>
              </a>
            ))}
          </nav>
        )}
      </section>
      {marketplace ? (
        <section>
          <div className="fg-ws-sec">Marketplace</div>
          <a href={marketplace} className="fg-ws-app-tile">
            <b>Find an app</b>
            <span className="fg-muted">
              Forgeron's apps for your Organization. Install one if you are an admin, or ask the
              admins for it.
            </span>
          </a>
        </section>
      ) : null}
      {launcher.mcp && launcher.apps.length > 0 ? (
        <div className="fg-ws-cols">
          <Assistants mcp={launcher.mcp} />
        </div>
      ) : null}
    </HubFrame>
  );
}

export const home = page({ name: "home", path: "/", title: "Hub", access: "read" }, Home);
