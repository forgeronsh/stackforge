// One app: who opens it, its versions, its secrets.
import { page } from "@stackforge/sdk";
import { navigate, useParams, useQuery } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { useState } from "react";

import { AddButton } from "../../../../shared/ui/parts.tsx";
import { Empty } from "../../../../shared/ui/patterns.tsx";
import { Administration, Page, useHere } from "../../../../shared/ui/shell.tsx";
import { isSystem } from "../../../../shared/ui/org.ts";
import type { listSecrets } from "../../queries/list-secrets.query.ts";
import { GiveAccess } from "../../../../shared/ui/give-access.tsx";
import { Access } from "../app-access.tsx";
import { Secrets } from "../app-secrets.tsx";
import { Versions } from "../app-versions.tsx";

type View = "access" | "versions" | "secrets";
const isView = (view: string | undefined): view is View =>
  view === "access" || view === "versions" || view === "secrets";

function App() {
  const { org, launcher } = useHere();
  const { id = "", view: asked } = useParams<{ id?: string; view?: string }>();
  const [giving, setGiving] = useState(false);
  const secrets = useQuery<typeof listSecrets>("apps.secrets", { app: id });
  const app = org.apps.find((a) => a.id === id);
  const up = { label: "Apps", to: "/apps" };
  if (!app)
    return (
      <Page title="Not found" up={up} layout="list">
        <Empty
          scene="lost"
          title="No such app"
          text="It is not installed here."
          action={<Button onClick={() => navigate("/apps")}>See the apps</Button>}
        />
      </Page>
    );
  const view = isView(asked) ? asked : "access";
  const missing = secrets.data?.secrets.filter((s) => !s.set).length ?? 0;
  const url = launcher?.apps.find((a) => a.id === id)?.url;
  return (
    <Page
      title={app.name}
      up={up}
      views={{
        value: view,
        onChange: (v) => navigate(v === "access" ? `/apps/${id}` : `/apps/${id}/${v}`),
        options: [
          { value: "access", label: "Access" },
          { value: "versions", label: "Versions", ...(app.waiting ? { count: 1 } : {}) },
          { value: "secrets", label: "Secrets", ...(missing ? { count: missing } : {}) },
        ],
      }}
      tools={
        url ? (
          <Button variant="ghost" href={url}>
            Open
          </Button>
        ) : null
      }
      action={
        view === "access" && !isSystem(app) ? (
          <AddButton onClick={() => setGiving(true)}>Give access</AddButton>
        ) : null
      }
    >
      {view === "access" ? <Access app={app} /> : null}
      {view === "versions" ? <Versions app={app} /> : null}
      {view === "secrets" ? <Secrets app={app} state={secrets} /> : null}
      {giving ? <GiveAccess app={app} onClose={() => setGiving(false)} /> : null}
    </Page>
  );
}

const AppPage = () => (
  <Administration title="App">
    <App />
  </Administration>
);
export const appPage = page(
  { name: "app", path: "/apps/:id", title: "App", access: "read" },
  AppPage,
);
export const appViewPage = page(
  { name: "app.view", path: "/apps/:id/:view", title: "App", access: "read" },
  AppPage,
);
