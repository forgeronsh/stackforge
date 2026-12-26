// The one way the settings change a space.
import { useAction } from "@stackforge/sdk/pages";

import { useWiki, type SpaceLine } from "../../../../shared/ui/wiki.tsx";
import type { updateSpace } from "../../actions/update-space.action.ts";

export type Space = SpaceLine["space"];

/** Changes the space; `done` is said once it is. */
export function useSet(space: Space) {
  const wiki = useWiki();
  const update = useAction<typeof updateSpace>("spaces.update");
  return (change: Partial<Omit<Space, "id">>, done?: string) =>
    void wiki.attempt(() => update.run({ space: space.id, ...change }), done);
}
