// Who else has this issue open, live (realtime, M03): their faces, and who is writing a comment.
// The person themselves is left out.
import { Avatar } from "@stackforge/ui/avatar";
import { useLauncher, usePresence } from "@stackforge/sdk/pages";
import { useContext } from "react";

import { PeopleContext } from "./people.tsx";

export function Watchers(props: { issueId: string; typing: boolean }) {
  const me = useLauncher()?.person.id;
  const people = useContext(PeopleContext);
  const members = usePresence("issue", props.issueId, { typing: props.typing });
  const others = members.filter((m) => m.id !== me);
  if (others.length === 0) return null;
  const nameOf = (m: { id: string; name: string | null }) => m.name ?? people.name(m.id);
  const typing = others.filter((m) => (m.state as { typing?: unknown }).typing === true);
  return (
    <span className="fg-ap-end tk-here" aria-label="Also on this issue">
      {typing.length > 0 ? (
        <span>
          {typing.map(nameOf).join(", ")} {typing.length > 1 ? "are" : "is"} writing
        </span>
      ) : null}
      {others.slice(0, 5).map((m) => (
        <Avatar key={m.id} name={nameOf(m)} size={20} title={`${nameOf(m)} is here`} />
      ))}
      {others.length > 5 ? <span>+{others.length - 5}</span> : null}
    </span>
  );
}
