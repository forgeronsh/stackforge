// What every part of a page may need: the person, the types, and names for ids.
import type { ResultOf } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { AvatarGroupCount, AvatarGroup } from "@stackforge/ui/identity";
import { createContext, useContext, type ReactNode } from "react";

import type { listTypes, PersonValue } from "../../modules/types/index.ts";

export type TypeView = ResultOf<typeof listTypes>["types"][number];

export interface App {
  me: string;
  admin: boolean;
  /** False until an admin said who approves. */
  ready: boolean;
  types: TypeView[];
}

export const AppContext = createContext<App>({ me: "", admin: false, ready: true, types: [] });
export const useApp = (): App => useContext(AppContext);

const Names = createContext<ReadonlyMap<string, PersonValue>>(new Map());

/** The people a query named, for what is drawn inside. */
export function People({ of, children }: { of: readonly PersonValue[]; children: ReactNode }) {
  return <Names.Provider value={new Map(of.map((p) => [p.id, p]))}>{children}</Names.Provider>;
}

export function usePeople() {
  const names = useContext(Names);
  const { me } = useApp();
  const get = (id: string) => names.get(id);
  const name = (id: string) => (id === me ? "You" : (get(id)?.name ?? "Someone"));
  return {
    get,
    name,
    /** The first name, as in a sentence: "Waiting for Inès", "Waiting for you". */
    first: (id: string) => (id === me ? "you" : (get(id)?.name.split(" ")[0] ?? "someone")),
  };
}

export function Face({ id, size, title }: { id: string; size?: number; title?: boolean }) {
  const { get } = usePeople();
  const person = get(id);
  return (
    <Avatar
      name={person?.name ?? "?"}
      {...(size ? { size } : {})}
      {...(person?.avatar ? { src: person.avatar } : {})}
      {...(title && person ? { title: person.name } : {})}
    />
  );
}

const SHOWN = 4;
export function Faces({ ids }: { ids: readonly string[] }) {
  const left = ids.length - SHOWN;
  return (
    <AvatarGroup aria-hidden="true">
      {ids.slice(0, SHOWN).map((id) => (
        <Face key={id} id={id} size={18} />
      ))}
      {left > 0 ? <AvatarGroupCount size={18}>+{left}</AvatarGroupCount> : null}
    </AvatarGroup>
  );
}
