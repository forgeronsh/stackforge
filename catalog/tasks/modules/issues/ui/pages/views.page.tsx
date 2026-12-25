// The saved views: those everyone or a team sees, then one's own.
import { ViewIcon } from "@forgeron/icons";
import { EmptyView, ListGroup, ListRow } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { page } from "@stackforge/sdk";
import { navigate, type ResultOf } from "@stackforge/sdk/pages";
import { useContext } from "react";
import { CatalogContext } from "../../../../shared/ui/catalog.ts";
import { filterWords } from "../../../../shared/ui/filter-words.ts";
import { PeopleContext, Who } from "../../../../shared/ui/people.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { Frame, inTasks, Loading } from "../../../../shared/ui/shell.tsx";
import type { listViews } from "../../../views/index.ts";

type Saved = ResultOf<typeof listViews>[number];

function Part(props: { label: string; views: readonly Saved[] }) {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  if (props.views.length === 0) return null;
  return (
    <ListGroup label={props.label} count={props.views.length}>
      {props.views.map((view) => (
        <ListRow
          key={view.id}
          title={view.name}
          href={`/views/${view.id}`}
          onOpen={() => navigate(`/views/${view.id}`)}
          start={
            <span className="fg-ap-none fg-mline">
              <Icon icon={ViewIcon} size={12} variant="mono" />
            </span>
          }
        >
          <span className="tk-vf">{filterWords(view.filter, catalog, people, view.teamId)}</span>
          <Who id={view.ownerId} size={20} />
        </ListRow>
      ))}
    </ListGroup>
  );
}

/** Inside the frame, where the owners' names are known. */
function Views() {
  const found = useRead<typeof listViews>("views.list", {});
  return (
    <Frame people={found.data?.map((v) => v.ownerId) ?? []} title={<b>Views</b>}>
      {!found.data ? (
        <Loading error={found.error} loading={found.loading} />
      ) : found.data.length === 0 ? (
        <EmptyView
          scene="parts"
          title="No view yet"
          text="Filter a list, then save it as a view."
          action={<Button onClick={() => navigate("/")}>Go to My work</Button>}
        />
      ) : (
        <div className="fg-ap-scroll">
          <Part label="Shared" views={found.data.filter((v) => v.shared)} />
          <Part label="Only you" views={found.data.filter((v) => !v.shared)} />
        </div>
      )}
    </Frame>
  );
}

export const viewsPage = page(
  { name: "views", path: "/views", title: "Views", access: "read" },
  inTasks(Views),
);
