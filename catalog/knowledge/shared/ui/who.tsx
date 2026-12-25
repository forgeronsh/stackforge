// Who access or a reading is given to: everyone, a team, a person.
import { UserMultipleIcon } from "@forgeron/icons";
import { useQuery } from "@stackforge/sdk/pages";
import { Input } from "@stackforge/ui/form";
import { useEffect, useState } from "react";

import type { listGroups } from "../../modules/people/index.ts";
import { ROLES, type Role } from "../access.ts";
import { Ico } from "./bits.tsx";
import { peopleNamed } from "./editor/typed.tsx";
import { Face, useNames } from "./names.tsx";

export const ROLE_NAMES: Record<Role, string> = {
  read: "Can read",
  comment: "Can comment",
  edit: "Can edit",
};
export const ROLE_OPTIONS = ROLES.map((value) => ({ value, label: ROLE_NAMES[value] }));

const isGroup = (subject: string): boolean => subject === "everyone" || subject.startsWith("team:");

/** The name of whoever `subject` is. */
export function useSubjects() {
  const names = useNames();
  const groups = useQuery<typeof listGroups>("people.groups", {});
  const all = [{ subject: "everyone", name: "Everyone" }, ...(groups.data ?? [])];
  return {
    groups: all,
    name: (subject: string): string =>
      isGroup(subject)
        ? (all.find((g) => g.subject === subject)?.name ?? "A team that is gone")
        : names.name(subject),
  };
}

export const SubjectMark = ({ subject }: { subject: string }) =>
  isGroup(subject) ? (
    <span className="k-acc-g">
      <Ico i={UserMultipleIcon} />
    </span>
  ) : (
    <Face id={subject} />
  );

export interface WhoPickerProps {
  label: string;
  onPick: (subject: string) => void;
  /** Without it, only people. */
  groups?: boolean;
  without?: readonly string[];
  autoFocus?: boolean;
}

/** A field that finds people, and teams, by the start of their name. */
export function WhoPicker({ label, onPick, groups, without = [], autoFocus }: WhoPickerProps) {
  const subjects = useSubjects();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [people, setPeople] = useState<string[]>([]);
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!open) return;
    let gone = false;
    void peopleNamed(text.trim()).then((found) => gone || setPeople(found.map((p) => p.id)));
    return () => {
      gone = true;
    };
  }, [open, text]);
  const wanted = text.trim().toLowerCase();
  const found = [
    ...(groups
      ? subjects.groups.filter((g) => g.name.toLowerCase().includes(wanted)).map((g) => g.subject)
      : []),
    ...people,
  ]
    .filter((s) => !without.includes(s))
    .slice(0, 8);
  const pick = (subject: string) => {
    onPick(subject);
    setText("");
    setOpen(false);
  };
  return (
    <div className="k-pick">
      <Input
        value={text}
        placeholder={label}
        aria-label={label}
        role="combobox"
        aria-expanded={open}
        {...(autoFocus ? { autoFocus, "data-autofocus": true } : {})}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
          setAt(0);
        }}
        onKeyDown={(event) => {
          if (!open || found.length === 0) return;
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step !== 0) setAt((at + step + found.length) % found.length);
          else if (event.key === "Enter") pick(found[Math.min(at, found.length - 1)]!);
          else if (event.key === "Escape") {
            event.stopPropagation();
            setOpen(false);
          } else return;
          event.preventDefault();
        }}
      />
      {open && found.length > 0 ? (
        <div className="k-who" role="listbox" aria-label={label}>
          {found.map((subject, n) => (
            <button
              key={subject}
              type="button"
              role="option"
              aria-selected={n === at}
              className={n === at ? "fg-fmenu-i fg-on" : "fg-fmenu-i"}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(subject);
              }}
            >
              <SubjectMark subject={subject} />
              <span className="k-cut">{subjects.name(subject)}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
