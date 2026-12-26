// One page of the wiki, or the way to ask for it.
import { page, z } from "@stackforge/sdk";
import { ApiError, action, type PageProps } from "@stackforge/sdk/pages";
import { useEffect } from "react";

import { Loading } from "../../../../shared/ui/bits.tsx";
import { useKept } from "../../../../shared/ui/kept.ts";
import { Closed } from "../../../../shared/ui/page/closed.tsx";
import { PageView } from "../../../../shared/ui/page/page-view.tsx";
import { Shell } from "../../../../shared/ui/shell.tsx";
import { inWiki } from "../../../../shared/ui/wiki.tsx";
import type { visitPage } from "../../actions/visit-page.action.ts";
import type { getPage } from "../../queries/get-page.query.ts";

function OnePage({ id }: { id: string }) {
  const found = useKept<typeof getPage>(
    "pages.get",
    { page: id },
    { live: { channel: "page", key: id } },
  );
  const { data, error } = found;
  const there = data !== undefined;
  useEffect(() => {
    if (there) action<typeof visitPage>("pages.visit", { page: id }).catch(() => {});
  }, [id, there]);
  if (error instanceof ApiError && error.code === "NOT_FOUND") return <Closed id={id} />;
  if (data) return <PageView data={data} />;
  return (
    <Shell title={null}>
      {error ? <p className="fg-ws-error">{error.message}</p> : <Loading />}
    </Shell>
  );
}

const PageScreen = inWiki(({ params }: PageProps<{ id: string }>) => (
  <OnePage key={params.id} id={params.id} />
));

export const pagePage = page(
  {
    name: "page",
    path: "/p/:id",
    title: "Page",
    access: "read",
    params: z.object({ id: z.string().min(1).max(100) }),
  },
  PageScreen,
);
