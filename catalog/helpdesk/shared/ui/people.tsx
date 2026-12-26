// Who is who: pages read the people of the Organization once and every mark below them shows a
// name and a face, never an id.
import { Avatar } from "@stackforge/ui/avatar";
import { createContext, useContext } from "react";

interface Person {
  id: string;
  name: string;
  avatar: string | null;
}

export interface People {
  list: readonly Person[];
  name(id: string | null): string;
  find(id: string | null): Person | undefined;
}

interface Found {
  id: string;
  name: string | null;
  avatar: string | null;
}

/** `me` names the person who looks when they gave no name: they know their own address. */
export function peopleOf(
  found: readonly Found[] = [],
  me?: { id: string; name: string } | null,
): People {
  const list = found.map((p) => ({
    ...p,
    name: p.name ?? (p.id === me?.id ? me.name : "Unnamed member"),
  }));
  const byId = new Map(list.map((p) => [p.id, p]));
  return {
    list,
    find: (id) => (id ? byId.get(id) : undefined),
    // Someone who left, or a list still loading.
    name: (id) => (id ? (byId.get(id)?.name ?? "Someone") : "Nobody"),
  };
}

export const PeopleContext = createContext<People>(peopleOf());

/** A person's face, or the empty mark for nobody. */
export function Who(props: { id: string | null; size?: number }) {
  const people = useContext(PeopleContext);
  const person = people.find(props.id);
  const size = props.size ?? 16;
  if (!props.id) return <Avatar name="" size={size} variant="empty" title="No assignee" />;
  const name = people.name(props.id);
  return (
    <Avatar
      name={name}
      size={size}
      title={name}
      {...(person?.avatar ? { src: person.avatar } : {})}
    />
  );
}

/** The same people for a picker of the kit. */
export const peopleOptions = (people: People) =>
  people.list.map((p) => ({ id: p.id, name: p.name, ...(p.avatar ? { src: p.avatar } : {}) }));
