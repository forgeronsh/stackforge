// The pages of a space: as they are ordered, those to check, the drafts.
import {
  ArrowRight01Icon,
  CheckmarkBadge01Icon,
  Settings01Icon,
  UserMultipleIcon,
} from "@forgeron/icons";
import { page, z } from "@stackforge/sdk";
import { navigate, type PageProps } from "@stackforge/sdk/pages";
import { FilterButton, FilterLine, type FilterValues } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { Pills } from "@stackforge/ui/trame-marks";
import { useState, type CSSProperties, type ReactNode } from "react";

import { isLate, isVerified, Loading, Nothing, PageRow } from "../../../../shared/ui/bits.tsx";
import { Face, useNames } from "../../../../shared/ui/names.tsx";
import { Shell } from "../../../../shared/ui/shell.tsx";
import { Stamp } from "../../../../shared/ui/stamp.tsx";
import {
  inWiki,
  titleOf,
  useWiki,
  type PageLine,
  type SpaceLine,
} from "../../../../shared/ui/wiki.tsx";

type View = "all" | "check" | "drafts";
const EMPTY: Record<View, string> = {
  all: "Write the first one: a procedure, a decision, notes.",
  check: "Every page of this space is up to date.",
  drafts: "No draft for now.",
};
const stateOf = (p: PageLine) => (isLate(p) ? "late" : isVerified(p) ? "ok" : "none");

function Branch({ pages, depth }: { pages: PageLine[]; depth: number }): ReactNode {
  const wiki = useWiki();
  const [shut, setShut] = useState<readonly string[]>([]);
  return pages.map((p) => {
    const under = wiki.tree.under(p.id);
    const closed = shut.includes(p.id);
    return (
      <div key={p.id} className="k-tree" style={{ "--d": depth } as CSSProperties}>
        {under.length > 0 ? (
          <button
            type="button"
            className="k-twist"
            aria-expanded={!closed}
            aria-label={`${closed ? "Unfold" : "Fold"} ${titleOf(p)}`}
            onClick={() => setShut(closed ? shut.filter((id) => id !== p.id) : [...shut, p.id])}
          >
            <Icon icon={ArrowRight01Icon} size={12} variant="mono" />
          </button>
        ) : null}
        <PageRow page={p} />
        {under.length > 0 && !closed ? <Branch pages={under} depth={depth + 1} /> : null}
      </div>
    );
  });
}

function SpaceView({ line }: { line: SpaceLine }) {
  const { space, manages } = line;
  const wiki = useWiki();
  const names = useNames();
  const [view, setView] = useState<View>("all");
  const [filters, setFilters] = useState<FilterValues>({});
  const all = wiki.pages.filter((p) => p.spaceId === space.id);
  const check = all.filter((p) => isLate(p) || p.status === "review");
  const drafts = all.filter((p) => p.status === "draft");
  const list = (view === "check" ? check : view === "drafts" ? drafts : all).filter(
    (p) =>
      (!filters.owner || filters.owner.includes(p.ownerId)) &&
      (!filters.state || filters.state.includes(stateOf(p))),
  );
  const fields = [
    {
      id: "owner",
      label: "Owner",
      icon: UserMultipleIcon,
      options: [...new Set(all.map((p) => p.ownerId))].map((id) => ({
        value: id,
        label: names.name(id),
        glyph: <Face id={id} size={16} />,
      })),
    },
    {
      id: "state",
      label: "Verified",
      icon: CheckmarkBadge01Icon,
      options: [
        { value: "ok", label: "Verified" },
        { value: "late", label: "To check" },
        { value: "none", label: "Not yet" },
      ],
    },
  ];
  const writes = wiki.writes(space.id);
  const pills = (className: string) => (
    <Pills<View>
      className={className}
      label="Pages shown"
      value={view}
      onChange={setView}
      options={[
        { value: "all", label: "Pages" },
        { value: "check", label: `To check ${check.length || ""}`.trim() },
        ...(writes
          ? [{ value: "drafts" as const, label: `Drafts ${drafts.length || ""}`.trim() }]
          : []),
      ]}
    />
  );
  const filtered = Object.keys(filters).length > 0;
  const filter = { fields, value: filters, onChange: setFilters };
  return (
    <Shell
      title={
        <>
          <b className="k-cut">{space.name}</b>
          {pills("k-wide")}
        </>
      }
      actions={
        <>
          <span className="k-wide">
            <FilterButton {...filter} />
          </span>
          {manages ? (
            <IconButton
              icon={Settings01Icon}
              label="Settings of the space"
              size="sm"
              onClick={() => navigate(`/s/${encodeURIComponent(space.id)}/settings`)}
            />
          ) : null}
          {writes ? (
            <Button size="sm" variant="primary" onClick={() => wiki.write({ space: space.id })}>
              New page
            </Button>
          ) : null}
        </>
      }
    >
      <FilterLine {...filter} />
      <div className="fg-ap-scroll">
        <div className="k-sp">
          {pills("fg-ap-only-phone")}
          {space.description ? (
            <div className="k-sp-h">
              <Stamp id={space.stamp} size={48} />
              <p>{space.description}</p>
            </div>
          ) : null}
          {list.length === 0 ? (
            <Nothing
              scene={view === "all" ? "parts" : "done"}
              title={view === "all" ? "No page here" : "All good"}
              text={filtered ? "Change the filter." : EMPTY[view]}
            />
          ) : view === "all" && !filtered ? (
            <Branch pages={wiki.tree.top(space.id)} depth={0} />
          ) : (
            list.map((p) => <PageRow key={p.id} page={p} />)
          )}
        </div>
      </div>
    </Shell>
  );
}

function SpaceScreen({ params }: PageProps<{ id: string }>) {
  const wiki = useWiki();
  const line = wiki.space(params.id);
  if (line) return <SpaceView key={params.id} line={line} />;
  return (
    <Shell title={<b>Space</b>}>
      {wiki.ready ? (
        <Nothing
          scene="lost"
          title="You cannot open this space"
          text="It is closed to you, or it is gone."
        />
      ) : (
        <Loading />
      )}
    </Shell>
  );
}

export const spacePage = page(
  {
    name: "space",
    path: "/s/:id",
    title: "Space",
    access: "read",
    params: z.object({ id: z.string().min(1).max(100) }),
  },
  inWiki(SpaceScreen),
);
