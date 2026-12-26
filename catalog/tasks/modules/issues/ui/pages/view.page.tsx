// One saved view: the issues its filter finds, displayed the way it was saved.
import { Delete02Icon, MoreHorizontalIcon } from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { page } from "@stackforge/sdk";
import { Link, navigate, useAction, useLauncher, useParams } from "@stackforge/sdk/pages";
import type { ResultOf } from "@stackforge/sdk/pages";
import { useContext } from "react";
import { CatalogContext } from "../../../../shared/ui/catalog.ts";
import { Listed, MOST, ShapeTools, useShape } from "../../../../shared/ui/listed.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { AddIssue, Frame, inTasks, Loading } from "../../../../shared/ui/shell.tsx";
import { useTools } from "../../../../shared/ui/use-tools.ts";
import type { listViews, saveView } from "../../../views/index.ts";
import type { listIssues } from "../../queries/list-issues.query.ts";

type Saved = ResultOf<typeof listViews>[number];

const crumbs = (name: string) => (
  <>
    <Link to="/views">Views</Link>
    <b>{name}</b>
  </>
);

/** Groupings and orders the lists of Tasks do not draw fall back to the usual ones. */
const known = <T extends string>(value: string, all: readonly T[], usual: T): T =>
  all.find((v) => v === value) ?? usual;

function OneView({ view }: { view: Saved }) {
  const catalog = useContext(CatalogContext);
  const me = useLauncher()?.person.id;
  const tools = useTools();
  const save = useAction<typeof saveView>("views.save").run;
  const { display } = view;
  const shape = useShape({
    layout: display.layout,
    group: known(display.groupBy, ["status", "assignee", "priority", "project", "none"], "status"),
    order: known(display.orderBy, ["priority", "due", "title"], "priority"),
    closed: display.showCompleted !== "none",
    // The facts the saved display has no word for are always shown: they are rare and matter.
    marks: [...display.properties.map((p) => (p === "assignee" ? "owner" : p)), "subs", "sla"],
  });
  const found = useRead<typeof listIssues>(
    "issues.list",
    { ...view.filter, limit: MOST },
    { live: "issues" },
  );
  const teamIds = view.teamId ? [view.teamId] : catalog.teams.map((t) => t.id);
  const remove = () => {
    save({ viewId: view.id, archive: true }).then(() => {
      navigate("/views");
      tools.say(`${view.name} deleted`, () => {
        save({ viewId: view.id, archive: false }).catch(tools.fail);
      });
    }, tools.fail);
  };
  return (
    <Frame
      start={view.teamId ? { teamId: view.teamId } : {}}
      people={found.data?.map((i) => i.assigneeId) ?? []}
      title={crumbs(view.name)}
      actions={
        <>
          <ShapeTools shape={shape} teamIds={teamIds} />
          {view.ownerId === me ? (
            <ActionMenu
              label="More"
              align="end"
              trigger={<IconButton icon={MoreHorizontalIcon} label="More" size="sm" />}
              items={[{ id: "delete", label: "Delete the view", icon: Delete02Icon, danger: true }]}
              onSelect={remove}
            />
          ) : null}
          <AddIssue />
        </>
      }
    >
      {found.error && !found.data ? <Loading error={found.error} loading={false} /> : null}
      <Listed
        issues={found.data}
        shape={shape}
        teamIds={teamIds}
        teamId={view.teamId}
        conditions={view.filter}
        empty={
          <EmptyView
            scene="search"
            title="Nothing in this view"
            text="An issue shows up here as soon as it fits."
            action={<Button onClick={() => navigate("/views")}>See the views</Button>}
          />
        }
      />
    </Frame>
  );
}

function ViewPage() {
  const { id } = useParams<{ id: string }>();
  const views = useRead<typeof listViews>("views.list", {});
  const view = views.data?.find((v) => v.id === id);
  if (view) return <OneView key={view.id} view={view} />;
  return (
    <Frame title={crumbs("")}>
      {views.data ? (
        <EmptyView
          scene="lost"
          title="No such view"
          text="It was deleted, or it is someone's own."
          action={<Button onClick={() => navigate("/views")}>See the views</Button>}
        />
      ) : (
        <Loading error={views.error} loading={views.loading} />
      )}
    </Frame>
  );
}

export const viewPage = page(
  { name: "view", path: "/views/:id", title: "View", access: "read" },
  inTasks(ViewPage),
);
