// The first page a member sees: the apps they may open, each with its one line, and how to reach
// them from Claude. The list comes from the runtime and follows the person's access: an app no
// team of theirs was given is not there. The layout of the workspace prototype's hub.
import { AppMark } from "@stackforge/ui/blocks/workspace";
import { Blueprint } from "@stackforge/ui/blueprint";
import { Button } from "@stackforge/ui/button";
import { page } from "@stackforge/sdk";
import { Link, useLauncher } from "@stackforge/sdk/pages";

import { greeting } from "../../../../shared/ui/account.ts";
import { Assistants } from "../../../../shared/ui/assistants.tsx";
import { HubFrame, Loading } from "../../../../shared/ui/frame.tsx";
import { Grain } from "../../../../shared/ui/grain.tsx";

const today = () =>
  new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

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
      <header className="hub-hero">
        <h1>{first ? `${hello}, ${first}` : hello}.</h1>
        <p>
          {today()}. {launcher.organization.name} · <Link to="/account">Your account</Link>
        </p>
      </header>
      {launcher.apps.length === 0 ? (
        <div className="fg-bempty">
          <Blueprint scene="tray" />
          <b>No app is open to you yet</b>
          <p>An admin gives your teams access to apps; they show here once given.</p>
        </div>
      ) : (
        <nav className="hub-apps" aria-label="Your apps">
          {launcher.apps.map((app, i) => (
            <a key={app.id} href={app.url} className="hub-app" data-app={app.id}>
              <span className="hub-view">
                <Grain seed={i + 1} className="hub-grain" />
                {app.icon ? (
                  <img className="hub-stamp" src={app.icon} alt="" width={72} height={72} />
                ) : (
                  <AppMark app={app} size={56} />
                )}
              </span>
              <b>{app.name}</b>
              {app.summary ? <span>{app.summary}</span> : null}
            </a>
          ))}
        </nav>
      )}
      {marketplace ? (
        <section className="hub-end">
          <h2>Need another app?</h2>
          <p>
            Forgeron's apps for your Organization. Install one if you are an admin, or ask the
            admins for it.
          </p>
          <Button href={marketplace}>Find an app</Button>
        </section>
      ) : null}
      {launcher.mcp && launcher.apps.length > 0 ? (
        <div className="hub-claude">
          <Assistants mcp={launcher.mcp} />
        </div>
      ) : null}
    </HubFrame>
  );
}

export const home = page({ name: "home", path: "/", title: "Hub", access: "read" }, Home);
