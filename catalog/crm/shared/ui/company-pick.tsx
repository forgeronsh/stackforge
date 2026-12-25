// Choosing a company among thousands: the server searches as you type; a new one is added there.
import { Building02Icon, PlusIcon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@stackforge/ui/command";
import { Popover } from "@stackforge/ui/popover";
import { useState, type ReactElement } from "react";

import type { findRecords } from "../../modules/records/index.ts";
import { useCached } from "./api.ts";
import { ic } from "./parts.tsx";
import { useCrm } from "./store.tsx";

export interface NamedCompany {
  id: string;
  name: string;
}

export function CompanyFinder(props: {
  trigger: ReactElement;
  onPick: (company: NamedCompany) => void;
  /** Already there: not offered. */
  without?: ReadonlySet<string>;
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      label="Choose a company"
      width={300}
      align={props.align ?? "start"}
      open={open}
      onOpenChange={setOpen}
      trigger={props.trigger}
      className="c-finder"
    >
      <Search
        without={props.without}
        onPick={(company) => {
          setOpen(false);
          props.onPick(company);
        }}
      />
    </Popover>
  );
}

function Search(props: {
  onPick: (company: NamedCompany) => void;
  without: ReadonlySet<string> | undefined;
}) {
  const { act } = useCrm();
  const [text, setText] = useState("");
  const typed = text.trim();
  const found = useCached<typeof findRecords>("records.find", { text: typed, limit: 20 });
  const companies = (found.data?.companies ?? []).filter((c) => !props.without?.has(c.id));
  const known = companies.some((c) => c.name.toLowerCase() === typed.toLowerCase());
  const create = async () => {
    const company = await act("records.createCompany", { name: typed });
    if (company) props.onPick(company);
  };
  return (
    <Command shouldFilter={false}>
      <CommandInput
        autoFocus
        placeholder="Name of the company"
        value={text}
        maxLength={100}
        onValueChange={setText}
      />
      <CommandList>
        {!companies.length && typed === "" ? <CommandEmpty>No company yet</CommandEmpty> : null}
        <CommandGroup>
          {companies.map((company) => (
            <CommandItem
              key={company.id}
              value={company.id}
              onSelect={() => props.onPick({ id: company.id, name: company.name })}
            >
              <Avatar name={company.name} size={16} />
              <span className="c-cut">{company.name}</span>
              <span className="c-h-end fg-faint">{company.city}</span>
            </CommandItem>
          ))}
          {typed && !known && !found.stale ? (
            <CommandItem value="new" onSelect={() => void create()}>
              {ic(PlusIcon)}
              <span className="c-cut">New company “{typed}”</span>
            </CommandItem>
          ) : null}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

export const CompanyPick = (props: {
  value: NamedCompany | null;
  onChange: (company: NamedCompany) => void;
}) => (
  <CompanyFinder
    onPick={props.onChange}
    trigger={
      <button type="button" className="fg-selm-trigger c-pbtn">
        {props.value ? <Avatar name={props.value.name} size={16} /> : ic(Building02Icon)}
        <span className="c-cut">{props.value?.name ?? "Company"}</span>
      </button>
    }
  />
);
