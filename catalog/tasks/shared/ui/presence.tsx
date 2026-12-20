// Who else has this issue open, live (realtime, M03): their avatars in the title bar, and a
// line when someone is writing a comment. The person themselves is left out.
import { Avatar } from "@stackforge/ui/avatar";
import { usePresence } from "@stackforge/sdk/pages";

export function Watchers(props: { issueId: string; me: string | null; typing: boolean }) {
  const members = usePresence("issue", props.issueId, { typing: props.typing });
  const others = members.filter((m) => m.id !== props.me);
  if (others.length === 0) return null;
  const typing = others.filter((m) => (m.state as { typing?: unknown }).typing === true);
  const nameOf = (m: { id: string; name: string | null }) => m.name ?? m.id;
  return (
    <span className="fg-b-row" aria-label="Also on this issue">
      {typing.length > 0 ? (
        <span className="fg-faint">
          {typing.map(nameOf).join(", ")} {typing.length > 1 ? "are" : "is"} writing…
        </span>
      ) : null}
      {others.slice(0, 5).map((m) => (
        <Avatar key={m.id} name={nameOf(m)} size={20} title={`${nameOf(m)} is here`} />
      ))}
      {others.length > 5 ? <span className="fg-faint">+{others.length - 5}</span> : null}
    </span>
  );
}
