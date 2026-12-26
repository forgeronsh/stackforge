// The search window (Cmd K): the requests the person can see, and the types to start one from.
import { navigate } from "@stackforge/sdk/pages";
import { CommandPalette } from "@stackforge/ui/command-palette";

import type { listRequests } from "../../modules/requests/index.ts";
import { useApp } from "./app.tsx";
import { TypeMark } from "./flow-view.tsx";
import { typeIcon } from "./icons.ts";
import { useKept } from "./kept.ts";

export function Finder({ close }: { close: () => void }) {
  const { admin, types } = useApp();
  const mine = useKept<typeof listRequests>("requests.list", { scope: "mine" }).data;
  const others = useKept<typeof listRequests>("requests.list", {
    scope: admin ? "all" : "decide",
  }).data;
  const names = new Map(
    [...(mine?.people ?? []), ...(others?.people ?? [])].map((p) => [p.id, p.name]),
  );
  const all = [...(others?.requests ?? []), ...(mine?.requests ?? [])].filter(
    (r) => r.num !== null,
  );
  const found = [...new Map(all.map((r) => [r.id, r])).values()];
  return (
    <CommandPalette
      open
      onOpenChange={(open: boolean) => (open ? undefined : close())}
      placeholder="Find a request, or start one"
      onSelect={(to) => {
        close();
        navigate(to);
      }}
      groups={[
        {
          label: "Requests",
          items: found.map((r) => ({
            id: `/r/${r.id}`,
            label: r.title,
            hint: r.num ?? "",
            glyph: <TypeMark icon={r.icon} />,
            keywords: [r.typeName, names.get(r.byId) ?? ""],
          })),
        },
        {
          label: "Start one",
          items: types
            .filter((t) => t.live)
            .map((t) => ({
              id: `/new/${t.id}`,
              label: t.name,
              icon: typeIcon(t.icon),
              keywords: t.words.split(" "),
            })),
        },
      ]}
    />
  );
}
