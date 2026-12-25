// The Marketplace: the apps an Organization can add. An admin installs them; anyone else asks for
// one, with a line on why.
import { page } from "@stackforge/sdk";
import { Link, navigate, useAction, useLocation, useParams } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Textarea } from "@stackforge/ui/form";
import { SearchBox } from "@stackforge/ui/identity";
import { useState } from "react";

import { asks, byMaker, marketSlug, nameOf, type MarketApp } from "../../../../shared/ui/org.ts";
import { Block, Mark, Permissions } from "../../../../shared/ui/parts.tsx";
import { Empty } from "../../../../shared/ui/patterns.tsx";
import { Administration, Page, useChange, useHere } from "../../../../shared/ui/shell.tsx";
import type { requestApp } from "../../actions/request-app.action.ts";
import { Install } from "../install.tsx";

function Marketplace() {
  const { org, admin } = useHere();
  const [search, setSearch] = useState("");
  const rows = org.market.apps
    .filter((a) => `${a.name} ${a.summary}`.toLowerCase().includes(search.trim().toLowerCase()))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const grid = (list: MarketApp[]) => (
    <div className="ad-grid">
      {list.map((app) => (
        <button
          type="button"
          key={app.app_id}
          className="ad-app"
          onClick={() => navigate(`/marketplace/${marketSlug(app.app_id)}`)}
        >
          <Mark app={app} size={36} />
          <span className="ad-two">
            <b>{app.name}</b>
            <small>{app.summary}</small>
          </span>
          {app.installed ? null : !admin && app.requested ? <small>Asked</small> : null}
        </button>
      ))}
    </div>
  );
  const fresh = rows.filter((a) => !a.installed);
  const here = rows.filter((a) => a.installed);
  return (
    <Page
      title="Marketplace"
      layout="list"
      tools={
        <SearchBox
          placeholder="Find an app"
          aria-label="Find an app"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      }
    >
      <div className="ad-shop">
        {fresh.length ? (
          <Block title={admin ? "To add" : "You can ask for"}>{grid(fresh)}</Block>
        ) : null}
        {here.length ? <Block title="Already here">{grid(here)}</Block> : null}
        {rows.length ? null : search ? (
          <Empty
            scene="search"
            title="No app found"
            text={`Nothing matches “${search}”.`}
            action={<Button onClick={() => setSearch("")}>See every app</Button>}
          />
        ) : (
          <Empty scene="tray" title="Nothing to add yet" text="New apps show up here." />
        )}
      </div>
    </Page>
  );
}

function MarketplaceApp() {
  const { org, admin, launcher } = useHere();
  const { id = "" } = useParams<{ id?: string }>();
  const { search } = useLocation();
  const [asking, setAsking] = useState(false);
  const app = org.market.apps.find((a) => marketSlug(a.app_id) === id);
  const up = { label: "Marketplace", to: "/marketplace" };
  if (!app)
    return (
      <Page title="Not found" up={up} layout="list">
        <Empty
          scene="lost"
          title="No such app"
          text="It is not in the Marketplace."
          action={<Button onClick={() => navigate("/marketplace")}>See the apps</Button>}
        />
      </Page>
    );
  const installed = org.apps.find((a) => a.app_id === app.app_id);
  const url = launcher?.apps.find((a) => a.id === (installed?.id ?? id))?.url;
  const ask = asks(org.market).find((a) => a.app.app_id === app.app_id);
  const here = `/marketplace/${id}`;
  return (
    <Page
      title={app.name}
      up={up}
      action={
        app.installed ? (
          installed ? (
            <Button onClick={() => navigate(`/apps/${installed.id}`)}>Manage</Button>
          ) : url ? (
            <Button href={url}>Open</Button>
          ) : null
        ) : admin ? (
          <Button variant="primary" onClick={() => navigate(`${here}?install=1`)}>
            Install
          </Button>
        ) : app.requested ? (
          <Button disabled>Asked</Button>
        ) : (
          <Button variant="primary" onClick={() => setAsking(true)}>
            Ask for it
          </Button>
        )
      }
    >
      <div className="ad-hero">
        <Mark app={app} size={56} />
        <div>
          <h2>{app.summary}</h2>
          <p>
            <span>By {byMaker(app.app_id)}</span>
            <span>Version {app.version}</span>
          </p>
        </div>
      </div>
      {admin && ask ? (
        <p className="ad-hint">
          <span>
            Asked by {ask.people.map((p) => nameOf(org, p)).join(", ")}.{" "}
            <Link to={`/requests/${id}`}>See why</Link>
          </span>
        </p>
      ) : null}
      <Block title="What it is allowed to do">
        {app.permissions.length ? (
          <Permissions list={app.permissions} />
        ) : (
          <p className="ad-q">Nothing outside its own pages and its own data.</p>
        )}
      </Block>
      {admin && !app.installed && search.get("install") ? (
        <Install app={app} onClose={() => navigate(here, { replace: true })} />
      ) : null}
      {asking ? <AskFor app={app} onClose={() => setAsking(false)} /> : null}
    </Page>
  );
}

function AskFor({ app, onClose }: { app: MarketApp; onClose: () => void }) {
  const change = useChange();
  const request = useAction<typeof requestApp>("marketplace.request");
  const [note, setNote] = useState("");
  const send = async () => {
    const done = await change(
      () => request.run({ app: app.app_id, note: note.trim() }),
      "Your admins see your request",
    );
    if (done) onClose();
  };
  return (
    <Dialog
      title={`Ask for ${app.name}`}
      description="Your admins see it with your note."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={request.pending} onClick={() => void send()}>
            Send
          </Button>
        </>
      }
    >
      <Field label="What would you use it for?">
        {(control) => (
          <Textarea
            {...control}
            data-autofocus=""
            rows={3}
            maxLength={280}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Field>
    </Dialog>
  );
}

export const marketplacePage = page(
  { name: "marketplace", path: "/marketplace", title: "Marketplace", access: "request" },
  () => (
    <Administration title="Marketplace" everyone>
      <Marketplace />
    </Administration>
  ),
);
export const marketplaceAppPage = page(
  { name: "marketplace.app", path: "/marketplace/:id", title: "Marketplace", access: "request" },
  () => (
    <Administration title="Marketplace" everyone>
      <MarketplaceApp />
    </Administration>
  ),
);
