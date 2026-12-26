// The views of a list: those the CRM gives, those the person saved, and the shared ones.
import {
  ArrowDown01Icon,
  Delete02Icon,
  Edit02Icon,
  MoreHorizontalIcon,
  Tick02Icon,
  UsersIcon,
} from "@forgeron/icons";
import { ActionMenu, type ActionMenuEntry } from "@stackforge/ui/action-menu";
import type { FilterValues } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Switch } from "@stackforge/ui/controls";
import { Input } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { Pills } from "@stackforge/ui/trame-marks";
import { useState, type ReactNode } from "react";

import type { View } from "./api.ts";
import { ic } from "./parts.tsx";
import { useCrm } from "./store.tsx";
import { toFilters, toValues, type ListPage } from "./use-pages.ts";
import { usePhone } from "./use-phone.ts";

export interface BuiltIn {
  id: string;
  name: string;
  filters: FilterValues;
}

/** Above this many, the views go in a menu; fewer fit when a record is open beside the list. */
const MOST_PILLS = { alone: 6, beside: 4 };
const shape = (filters: FilterValues) =>
  JSON.stringify(
    Object.entries(filters)
      .map(([field, values]) => [field, [...values].sort()])
      .sort(),
  );

export function useViews(page: ListPage, builtIns: readonly BuiltIn[], beside: boolean) {
  const crm = useCrm();
  const phone = usePhone();
  const [naming, setNaming] = useState<View | "new" | null>(null);
  const saved = crm.views.filter((view) => view.page === page);
  const all = [
    ...builtIns,
    ...saved.map(({ id, name, filters }) => ({ id, name, filters: toValues(filters) })),
  ];
  const state = crm.pages.of(page);
  const view = all.find((v) => v.id === state.view) ?? all[0]!;
  const own = saved.find((v) => v.id === view.id);
  const changed = shape(state.filters) !== shape(view.filters);
  const { layout, hidden } = crm.pages;

  const setFilters = (filters: FilterValues) => crm.pages.set(page, { view: view.id, filters });
  const pick = (id: string) => {
    const next = all.find((v) => v.id === id);
    if (!next) return;
    crm.pages.set(page, { view: id, filters: next.filters });
    const kept = saved.find((v) => v.id === id);
    if (page === "deals" && kept)
      crm.pages.setDisplay(kept.layout === "board" ? "board" : "list", hidden);
  };
  const write = async (name: string, shared: boolean, of?: View, filters = state.filters) => {
    setNaming(null);
    const view = await crm.act("lists.saveView", {
      ...(of ? { viewId: of.id } : {}),
      page,
      name,
      shared,
      filters: toFilters(filters),
      layout: page === "deals" && layout === "board" ? "board" : "table",
    });
    if (!view) return;
    crm.pages.set(page, { view: view.id, filters });
    crm.say(`View “${name}” saved`);
  };
  const remove = async (gone: View) => {
    crm.pages.set(page, { view: "all", filters: {} });
    if (!(await crm.act("lists.removeView", { viewId: gone.id }))) return;
    const { name, filters, layout: was, shared } = gone;
    crm.say(`View “${name}” deleted`, () =>
      crm.act("lists.saveView", { page, name, filters, layout: was, shared }),
    );
  };
  const mine = own && crm.can.write && (own.ownerId === crm.setup.me.id || crm.setup.me.manager);
  const menu: ActionMenuEntry[] = !own
    ? []
    : [
        ...(own.ownerId === crm.setup.me.id
          ? [
              ...(changed
                ? [{ id: "save", label: "Save the filters in this view", icon: Tick02Icon }]
                : []),
              { id: "name", label: "Rename", icon: Edit02Icon },
              { id: "share", label: "Everyone sees it", icon: UsersIcon, checked: own.shared },
            ]
          : []),
        { id: "delete", label: "Delete the view", icon: Delete02Icon, danger: true },
      ];
  const act = (id: string) => {
    if (!own) return;
    if (id === "save") void write(own.name, own.shared, own);
    if (id === "name") setNaming(own);
    if (id === "share") void write(own.name, !own.shared, own, toValues(own.filters));
    if (id === "delete") void remove(own);
  };
  const picker =
    phone || all.length > MOST_PILLS[beside ? "beside" : "alone"] ? (
      <ActionMenu
        label="Views"
        align="start"
        onSelect={pick}
        items={all.map((v) => ({ id: v.id, label: v.name, checked: v.id === view.id }))}
        trigger={
          <Button size="sm" variant="ghost">
            {view.name}
            {ic(ArrowDown01Icon)}
          </Button>
        }
      />
    ) : (
      <Pills
        label="View"
        value={view.id}
        onChange={pick}
        options={all.map((v) => ({ value: v.id, label: v.name }))}
      />
    );
  const views: ReactNode = (
    <>
      {picker}
      {mine ? (
        <ActionMenu
          label={`More on the view ${own.name}`}
          items={menu}
          onSelect={act}
          trigger={<IconButton icon={MoreHorizontalIcon} label={`More on ${own.name}`} size="sm" />}
        />
      ) : null}
      {naming ? (
        <NameView
          view={naming === "new" ? null : naming}
          onClose={() => setNaming(null)}
          onSave={(name, shared) =>
            void (naming === "new"
              ? write(name, shared)
              : write(name, shared, naming, toValues(naming.filters)))
          }
        />
      ) : null}
    </>
  );
  return {
    views,
    filters: state.filters,
    setFilters,
    /** Offered once the filters are no longer those of the view. */
    ...(changed && crm.can.write ? { onSave: () => setNaming("new") } : {}),
  };
}

function NameView(props: {
  view: View | null;
  onClose: () => void;
  onSave: (name: string, shared: boolean) => void;
}) {
  const [name, setName] = useState(props.view?.name ?? "");
  const [shared, setShared] = useState(props.view?.shared ?? false);
  const save = () => {
    if (name.trim()) props.onSave(name.trim(), shared);
  };
  return (
    <Dialog
      title={props.view ? "Rename the view" : "Save as a view"}
      onClose={props.onClose}
      footer={
        <>
          <Button onClick={props.onClose}>Cancel</Button>
          <Button variant="primary" disabled={!name.trim()} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="c-form"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Input
          autoFocus
          aria-label="Name of the view"
          placeholder="Name of the view"
          maxLength={60}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Switch
          label="Everyone sees it"
          checked={shared}
          onChange={(event) => setShared(event.target.checked)}
        />
      </form>
    </Dialog>
  );
}
