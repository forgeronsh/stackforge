// What each list can be filtered by, as the kit's filters draw it.
import {
  Building02Icon,
  Calendar01Icon,
  ChartUpIcon,
  Location01Icon,
  Tag01Icon,
  Target01Icon,
  UserIcon,
  UsersIcon,
} from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import type { FilterField } from "@stackforge/ui/blocks/app-view";

import { COMPANY_SIZES, COMPANY_TYPES, DEAL_SOURCES } from "../domain/choices.ts";
import { NONE } from "../domain/filters.ts";
import { StageMark } from "./parts.tsx";
import type { Crm } from "./store.tsx";

const same = (values: readonly string[]) => values.map((value) => ({ value, label: value }));

const owner = ({ team, who }: Crm, chosen: readonly string[]): FilterField => {
  // A view may name someone who left.
  const gone = chosen.filter((id) => id !== NONE && !team.some((p) => p.id === id));
  const people = [...team, ...gone.flatMap((id) => who(id) ?? [])];
  return {
    id: "owner",
    label: "Owner",
    icon: UserIcon,
    options: [
      ...people.map(({ id, name, src }) => ({
        value: id,
        label: name,
        glyph: <Avatar name={name} size={16} {...(src ? { src } : {})} />,
      })),
      { value: NONE, label: "Nobody" },
    ],
  };
};

export const dealFields = (crm: Crm, owners: readonly string[] = []): FilterField[] => [
  owner(crm, owners),
  {
    id: "stage",
    label: "Stage",
    icon: Target01Icon,
    options: crm.setup.stages.map((stage) => ({
      value: stage.id,
      label: stage.name,
      glyph: <StageMark stage={stage} />,
    })),
  },
  {
    id: "close",
    label: "Close",
    icon: Calendar01Icon,
    options: [
      { value: "late", label: "Late" },
      { value: "month", label: "This month" },
      { value: "next", label: "Next month" },
      { value: "later", label: "Later" },
      { value: NONE, label: "No date" },
    ],
  },
  { id: "source", label: "Source", icon: Tag01Icon, options: same(DEAL_SOURCES) },
  {
    id: "activity",
    label: "Activity",
    icon: ChartUpIcon,
    options: [
      { value: "moving", label: "Moving" },
      { value: "stalled", label: "Not moving" },
    ],
  },
];

export const companyFields = (
  crm: Crm,
  cities: readonly string[],
  owners: readonly string[] = [],
): FilterField[] => [
  { id: "type", label: "Type", icon: Tag01Icon, options: same(COMPANY_TYPES) },
  owner(crm, owners),
  { id: "city", label: "City", icon: Location01Icon, options: same(cities) },
  { id: "size", label: "Size", icon: UsersIcon, options: same(COMPANY_SIZES) },
];

export const peopleFields = (companies: readonly { id: string; name: string }[]): FilterField[] => [
  {
    id: "company",
    label: "Company",
    icon: Building02Icon,
    options: companies.map(({ id, name }) => ({ value: id, label: name })),
  },
  {
    id: "decides",
    label: "Decides",
    icon: UserIcon,
    options: [
      { value: "yes", label: "Makes the decision" },
      { value: "no", label: "Other" },
    ],
  },
];
