// The pages as the menu shows them: who is under whom, for what this person opens.
export interface Line {
  id: string;
  spaceId: string | null;
  parentId: string | null;
  position: number;
  title: string;
  ownerId: string;
}

export interface Outline<P extends Line> {
  /** The pages just under one, in order. */
  under: (id: string) => P[];
  /** The first level of a space. */
  top: (spaceId: string) => P[];
  /** The person's own pages, in no space. */
  own: P[];
  /** Pages opened to this person alone: their space, or the private corner they are in, is not. */
  shared: P[];
  /** The pages above one, the highest first. */
  above: (id: string) => P[];
}

const NONE: never[] = [];

/** A page whose parent this person does not open stands at the first level. */
export function outline<P extends Line>(
  pages: readonly P[],
  spaceIds: ReadonlySet<string>,
  me: string | null,
): Outline<P> {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const kids = new Map<string, P[]>();
  const tops = new Map<string, P[]>();
  const own: P[] = [];
  const shared: P[] = [];
  const push = (map: Map<string, P[]>, key: string, page: P) => {
    const list = map.get(key);
    if (list) list.push(page);
    else map.set(key, [page]);
  };
  for (const page of [...pages].sort((a, b) => a.position - b.position)) {
    if (page.parentId !== null && byId.has(page.parentId)) push(kids, page.parentId, page);
    else if (page.spaceId !== null && spaceIds.has(page.spaceId)) push(tops, page.spaceId, page);
    else if (page.spaceId === null && (me === null || page.ownerId === me)) own.push(page);
    else shared.push(page);
  }
  return {
    under: (id) => kids.get(id) ?? NONE,
    top: (id) => tops.get(id) ?? NONE,
    own,
    shared,
    above(id) {
      const path: P[] = [];
      let at = byId.get(byId.get(id)?.parentId ?? "");
      while (at && !path.includes(at)) {
        path.unshift(at);
        at = byId.get(at.parentId ?? "");
      }
      return path;
    },
  };
}
