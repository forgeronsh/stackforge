// The properties at the side of a record's page: what it holds, then what the managers added.
import { Avatar } from "@stackforge/ui/avatar";
import { Switch } from "@stackforge/ui/controls";
import { OptionPicker } from "@stackforge/ui/pickers";
import type { ReactNode } from "react";

import { COMPANY_SIZES, COMPANY_TYPES, DEAL_SOURCES } from "../domain/choices.ts";
import type { Company, Field, RecordData } from "./api.ts";
import { useChanges } from "./changes.ts";
import { CustomPick, type Custom, type CustomValue } from "./custom.tsx";
import { DayPick, OwnerPick, TextPick } from "./fields.tsx";
import { Go, TypeDot } from "./parts.tsx";
import { BASE, useCrm } from "./store.tsx";

const Prop = ({ label, children }: { label: string; children: ReactNode }) => (
  <>
    <dt title={label}>{label}</dt>
    <dd>{children}</dd>
  </>
);

export function TypePick({ company, locked }: { company: Company; locked: boolean }) {
  const { editCompanies } = useChanges();
  if (locked)
    return (
      <span className="c-fixed">
        <TypeDot type={company.type} />
        {company.type}
      </span>
    );
  return (
    <OptionPicker
      label="Type"
      value={company.type}
      options={COMPANY_TYPES.map((t) => ({ value: t, label: t, glyph: <TypeDot type={t} /> }))}
      onChange={(type) => void editCompanies([company.id], { type })}
    />
  );
}

/** One of a few words, or none. */
function Choice<T extends string>(props: {
  label: string;
  value: T | null;
  options: readonly T[];
  onChange: (value: T | null) => void;
  locked: boolean;
}) {
  if (props.locked) return <span className="c-fixed">{props.value}</span>;
  return (
    <OptionPicker<T | null>
      label={props.label}
      placeholder="Add"
      value={props.value}
      options={[
        { value: null, label: "None" },
        ...props.options.map((option) => ({ value: option, label: option })),
      ]}
      onChange={props.onChange}
    />
  );
}

export function Properties({ data, locked }: { data: RecordData; locked: boolean }) {
  const crm = useCrm();
  const { editDeals, editCompanies, editPerson } = useChanges();
  const { deal, person, company } = data;
  const custom = (fields: readonly Field[], values: Custom, save: (c: Change) => void) =>
    fields.map((field) => (
      <Prop key={field.id} label={field.label}>
        <CustomPick
          crm={crm}
          field={field}
          value={values[field.id]}
          locked={locked}
          onChange={(value) => save({ [field.id]: value })}
        />
      </Prop>
    ));
  if (deal)
    return (
      <dl className="fg-ap-propc">
        <Prop label="Close">
          <DayPick
            label="Expected close"
            value={deal.closeOn}
            locked={locked}
            onChange={(closeOn) => void editDeals([deal.id], { closeOn })}
          />
        </Prop>
        <Prop label="Owner">
          <OwnerPick
            value={deal.ownerId}
            locked={locked}
            onChange={(ownerId) => void editDeals([deal.id], { ownerId })}
          />
        </Prop>
        <Prop label="Source">
          <Choice
            label="Source"
            value={deal.source}
            options={DEAL_SOURCES}
            locked={locked}
            onChange={(source) => void editDeals([deal.id], { source })}
          />
        </Prop>
        {custom(crm.fields.deals, deal.custom, (c) => void editDeals([deal.id], { custom: c }))}
      </dl>
    );
  if (person)
    return (
      <dl className="fg-ap-propc">
        <Prop label="Company">
          <Go to={`${BASE.company}/${company.id}`} className="fg-pbtn">
            <Avatar name={company.name} size={20} />
            <span className="c-cut">{company.name}</span>
          </Go>
        </Prop>
        <Prop label="Job title">
          <TextPick
            label="Job title"
            value={person.role}
            locked={locked}
            onChange={(role) => void editPerson(person.id, { role })}
          />
        </Prop>
        <Prop label="Email">
          <TextPick
            label="Email"
            type="email"
            value={person.email ?? ""}
            locked={locked}
            onChange={(email) => void editPerson(person.id, { email: email || null })}
          />
        </Prop>
        <Prop label="Phone">
          <TextPick
            label="Phone"
            type="tel"
            value={person.phone}
            locked={locked}
            onChange={(phone) => void editPerson(person.id, { phone })}
          />
        </Prop>
        <Prop label="Decides">
          <Switch
            label={<span className="fg-sr-only">Makes the decision</span>}
            checked={person.decides}
            disabled={locked}
            onChange={(event) => void editPerson(person.id, { decides: event.target.checked })}
          />
        </Prop>
        {custom(crm.fields.people, person.custom, (c) => void editPerson(person.id, { custom: c }))}
      </dl>
    );
  return (
    <dl className="fg-ap-propc">
      <Prop label="Type">
        <TypePick company={company} locked={locked} />
      </Prop>
      <Prop label="Owner">
        <OwnerPick
          value={company.ownerId}
          locked={locked}
          onChange={(ownerId) => void editCompanies([company.id], { ownerId })}
        />
      </Prop>
      <Prop label="Website">
        <TextPick
          label="Website"
          value={company.website ?? ""}
          locked={locked}
          onChange={(website) => void editCompanies([company.id], { website: website || null })}
        />
      </Prop>
      <Prop label="City">
        <TextPick
          label="City"
          value={company.city}
          locked={locked}
          onChange={(city) => void editCompanies([company.id], { city })}
        />
      </Prop>
      <Prop label="Size">
        <Choice
          label="Size"
          value={company.size}
          options={COMPANY_SIZES}
          locked={locked}
          onChange={(size) => void editCompanies([company.id], { size })}
        />
      </Prop>
      <Prop label="Won so far">
        <span className="c-fixed">{crm.money(data.won)}</span>
      </Prop>
      {custom(
        crm.fields.companies,
        company.custom,
        (c) => void editCompanies([company.id], { custom: c }),
      )}
    </dl>
  );
}
type Change = Record<string, CustomValue | null>;
