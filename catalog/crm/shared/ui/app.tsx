// The CRM in the browser. Every page draws this one component: what a list was filtered by stays
// while a record is open, and the frame does not blink.
import { navigate, useLocation } from "@stackforge/sdk/pages";
import { Toaster } from "@stackforge/ui/overlays";
import "@stackforge/ui/styles.css";
import { useEffect } from "react";

import { CompaniesPage } from "./companies.tsx";
import { Create } from "./create.tsx";
import { DealsPage } from "./deals.tsx";
import { ImportPage } from "./import.tsx";
import { ListPage } from "./list.tsx";
import { Lost } from "./lost.tsx";
import { NEW_LIST } from "./page.tsx";
import { Wait } from "./parts.tsx";
import { PeoplePage } from "./people.tsx";
import { RecordPage } from "./record.tsx";
import { ReportsPage } from "./reports.tsx";
import { SettingsPage } from "./settings.tsx";
import { Store, useCrm } from "./store.tsx";
import { TodayPage } from "./today.tsx";
import "./crm.css";

const KINDS = { deals: "deal", companies: "company", people: "person" } as const;

function Place() {
  const { pathname } = useLocation();
  const { setCreating } = useCrm();
  const [, place = "", id] = pathname.split("/").map(decodeURIComponent);
  const newList = pathname === NEW_LIST;
  useEffect(() => {
    if (!newList) return;
    navigate("/companies", { replace: true });
    setCreating({ kind: "list" });
  }, [newList, setCreating]);
  if (newList) return null;
  if (id && place in KINDS)
    return <RecordPage key={pathname} kind={KINDS[place as keyof typeof KINDS]} id={id} />;
  if (place === "lists" && id) return <ListPage key={id} id={id} />;
  if (place === "deals") return <DealsPage />;
  if (place === "companies") return <CompaniesPage />;
  if (place === "people") return <PeoplePage />;
  if (place === "reports") return <ReportsPage />;
  if (place === "import") return <ImportPage />;
  if (place === "settings") return <SettingsPage />;
  return <TodayPage />;
}

function Dialogs() {
  const { creating, losing } = useCrm();
  return (
    <>
      {creating ? <Create key={creating.kind} what={creating} /> : null}
      {losing ? <Lost what={losing} /> : null}
    </>
  );
}

export function App() {
  return (
    <Toaster>
      <Store wait={(error) => <Wait error={error} />}>
        <Place />
        <Dialogs />
      </Store>
    </Toaster>
  );
}
