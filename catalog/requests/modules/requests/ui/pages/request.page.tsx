// One request on its own page: where a mail and the bell lead.
import { page, z } from "@stackforge/sdk";
import { navigate, type PageProps } from "@stackforge/sdk/pages";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";

import { useApp } from "../../../../shared/ui/app.tsx";
import { Crumbs, Frame } from "../../../../shared/ui/frame.tsx";
import { RequestView, useRequest } from "../request-view.tsx";
import type { Listed } from "../walk.tsx";

const PARENTS = {
  mine: ["/mine", "My requests"],
  decide: ["/", "To decide"],
  all: ["/all", "All requests"],
} as const;

/** The list this person finds the request in. */
const placeOf = (r: Listed | undefined, me: string): keyof typeof PARENTS =>
  !r || r.byId === me ? "mine" : r.askedIds.includes(me) ? "decide" : "all";

function Title({ request }: { request: Listed | undefined }) {
  const { me } = useApp();
  if (!request) return <b>Request</b>;
  const [to, parent] = PARENTS[placeOf(request, me)];
  return (
    <Crumbs to={to} parent={parent}>
      {request.num ?? "Draft"}
    </Crumbs>
  );
}

function RequestPage({ params: { id } }: PageProps<{ id: string }>) {
  const { data, error } = useRequest(id);
  return (
    <Frame place={(me) => placeOf(data?.request, me)} title={<Title request={data?.request} />}>
      {error && !data ? (
        <EmptyView
          scene="lost"
          title="This request does not exist"
          text="It may have been removed, or it is not yours to see."
          action={<Button onClick={() => navigate("/mine")}>See my requests</Button>}
        />
      ) : (
        <RequestView key={id} id={id} />
      )}
    </Frame>
  );
}

export const requestPage = page(
  {
    name: "request",
    path: "/r/:id",
    title: "Request",
    access: "read",
    params: z.object({ id: z.string() }),
  },
  RequestPage,
);
