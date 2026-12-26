// The history of a page: a line for each piece of work. Choosing one shows what it changed.
import { PencilEdit02Icon } from "@forgeron/icons";
import { query, useAction, useQuery, type ResultOf } from "@stackforge/sdk/pages";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Input } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { useState } from "react";

import { clock, dayName } from "../dates.ts";
import { Face, useNames } from "../names.tsx";
import { useWiki } from "../wiki.tsx";
import type { listVersions, nameVersion } from "../../../modules/pages/index.ts";

export type Version = ResultOf<typeof listVersions>["versions"][number];

export function HistoryPanel(props: {
  page: string;
  version: Version | null;
  canName: boolean;
  pick: (version: Version | null) => void;
}) {
  const { page, version, pick, canName } = props;
  const wiki = useWiki();
  const names = useNames();
  const first = useQuery<typeof listVersions>(
    "pages.versions",
    { page },
    { live: { channel: "page", key: page } },
  );
  const rename = useAction<typeof nameVersion>("pages.nameVersion");
  const [older, setOlder] = useState<{ versions: Version[]; next: string | null } | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const recent = first.data?.versions ?? [];
  const last = recent.at(-1)?.number ?? 0;
  const all = [...recent, ...(older?.versions ?? []).filter((v) => v.number < last)];
  const next = older ? older.next : (first.data?.next ?? null);
  const more = () =>
    wiki.attempt(async () => {
      const found = await query<typeof listVersions>("pages.versions", { page, after: next });
      setOlder({
        versions: [...(older?.versions ?? []), ...found.versions],
        next: found.next,
      });
    });
  return (
    <div className="k-panel-b k-vers">
      {all.map((v, i) => {
        const day = dayName(v.savedAt);
        const head = i === 0 || dayName(all[i - 1]!.savedAt) !== day;
        return (
          <div key={v.id}>
            {head ? <div className="k-lab">{day}</div> : null}
            {naming === v.id ? (
              <form
                className="k-ver"
                onSubmit={(event) => {
                  event.preventDefault();
                  const name = String(new FormData(event.currentTarget).get("name")).trim();
                  setNaming(null);
                  void wiki.attempt(() => rename.run({ version: v.id, name: name || null }));
                }}
              >
                <Input
                  autoFocus
                  name="name"
                  maxLength={80}
                  defaultValue={v.name ?? ""}
                  placeholder="Name this version"
                  aria-label="Name of the version"
                  onBlur={() => setNaming(null)}
                />
              </form>
            ) : (
              <div className="k-ver" data-on={version?.id === v.id || undefined}>
                <button type="button" aria-pressed={version?.id === v.id} onClick={() => pick(v)}>
                  <Face id={v.authorId} />
                  <span>
                    <b>{v.summary}</b>
                    <span className="fg-faint">
                      {[v.authorId, ...v.withIds].map((id) => names.name(id)).join(", ")},{" "}
                      {clock(v.savedAt)}
                    </span>
                  </span>
                </button>
                {v.name ? <Badge variant="outline">{v.name}</Badge> : null}
                {canName ? (
                  <IconButton
                    icon={PencilEdit02Icon}
                    label="Name this version"
                    size="sm"
                    onClick={() => setNaming(v.id)}
                  />
                ) : null}
              </div>
            )}
          </div>
        );
      })}
      {next ? (
        <Button size="sm" variant="ghost" className="k-self" onClick={() => void more()}>
          Show older ones
        </Button>
      ) : null}
      <p className="k-help">
        {all.length > 1
          ? "Choose a version to see what it changed. Restoring one adds a new line here, nothing is lost."
          : "This page has one version."}
      </p>
    </div>
  );
}
