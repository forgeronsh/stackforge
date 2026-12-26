// The pieces a record is made of, in its panel and on its page: its name, the marks that say what
// it is, its deals, its people, its menu.
import {
  Calendar01Icon,
  CallIcon,
  Location01Icon,
  Mail01Icon,
  PlusIcon,
  XIcon,
} from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Avatar } from "@stackforge/ui/avatar";
import { IconButton } from "@stackforge/ui/identity";

import type { Kind, RecordData, Target } from "./api.ts";
import { useChanges } from "./changes.ts";
import { DayPick, Inline, MoneyPick, OwnerPick, StagePick, TextPick } from "./fields.tsx";
import { Go, StageMark } from "./parts.tsx";
import { TypePick } from "./properties.tsx";
import { BASE, go, useCrm } from "./store.tsx";

export interface Rec {
  on: Target;
  data: RecordData;
}

export function kindOf(data: RecordData): Kind {
  return data.deal ? "deal" : data.person ? "person" : "company";
}
export const nameOf = (data: RecordData): string => (data.deal ?? data.person ?? data.company).name;

/** Whether the person may change this record. */
export function useLocked(data: RecordData): boolean {
  const { can } = useCrm();
  return data.deal ? !can.deal(data.deal) : !can.write;
}

export function Head({ data }: Rec) {
  const { editDeals, editCompanies, editPerson } = useChanges();
  const locked = useLocked(data);
  const { deal, person, company } = data;
  const rename = (name: string) =>
    void (deal
      ? editDeals([deal.id], { name })
      : person
        ? editPerson(person.id, { name })
        : editCompanies([company.id], { name }));
  return (
    <div className="c-head">
      <Avatar name={person ? person.name : company.name} size={36} />
      <div>
        <h1>
          <Inline label="Name" value={nameOf(data)} required locked={locked} onSave={rename} />
        </h1>
        {deal || person ? (
          <Go to={`${BASE.company}/${company.id}`}>{company.name}</Go>
        ) : (
          <Inline
            label="What it does"
            placeholder={locked ? "" : "What it does"}
            className="c-what"
            value={company.what}
            locked={locked}
            onSave={(what) => void editCompanies([company.id], { what })}
          />
        )}
      </div>
    </div>
  );
}

/** What a record is, on a line of marks you press to change. */
export function Chips({ data }: Rec) {
  const { move, editDeals, editCompanies, editPerson } = useChanges();
  const locked = useLocked(data);
  const { deal, person, company } = data;
  if (deal)
    return (
      <div className="fg-ap-chips">
        <StagePick value={deal.stageId} locked={locked} onChange={(id) => void move([deal], id)} />
        <MoneyPick
          label="Value"
          value={deal.value}
          locked={locked}
          onChange={(value) => void editDeals([deal.id], { value })}
        />
        <DayPick
          label="Expected close"
          icon={Calendar01Icon}
          value={deal.closeOn}
          locked={locked}
          onChange={(closeOn) => void editDeals([deal.id], { closeOn })}
        />
        <OwnerPick
          value={deal.ownerId}
          locked={locked}
          onChange={(ownerId) => void editDeals([deal.id], { ownerId })}
        />
      </div>
    );
  if (person)
    return (
      <div className="fg-ap-chips">
        <TextPick
          label="Job title"
          value={person.role}
          locked={locked}
          onChange={(role) => void editPerson(person.id, { role })}
        />
        <TextPick
          label="Email"
          type="email"
          icon={Mail01Icon}
          value={person.email ?? ""}
          locked={locked}
          onChange={(email) => void editPerson(person.id, { email: email || null })}
        />
        <TextPick
          label="Phone"
          type="tel"
          icon={CallIcon}
          value={person.phone}
          locked={locked}
          onChange={(phone) => void editPerson(person.id, { phone })}
        />
      </div>
    );
  return (
    <div className="fg-ap-chips">
      <TypePick company={company} locked={locked} />
      <TextPick
        label="City"
        icon={Location01Icon}
        value={company.city}
        locked={locked}
        onChange={(city) => void editCompanies([company.id], { city })}
      />
      <OwnerPick
        value={company.ownerId}
        locked={locked}
        onChange={(ownerId) => void editCompanies([company.id], { ownerId })}
      />
    </div>
  );
}

export function PeopleOf({ data }: Rec) {
  const { can, setCreating } = useCrm();
  const { editDeals } = useChanges();
  const { deal, person, company } = data;
  const locked = useLocked(data);
  if (person) return null;
  const inside = deal ? data.people.filter((p) => deal.personIds.includes(p.id)) : data.people;
  const others = data.people.filter((p) => !inside.includes(p));
  const named = { id: company.id, name: company.name };
  const create = () =>
    setCreating({
      kind: "person",
      company: named,
      ...(deal ? { deal: { id: deal.id, personIds: deal.personIds } } : {}),
    });
  return (
    <section className="c-sec">
      <h3>
        People
        {locked || !can.write ? null : deal ? (
          <ActionMenu
            label="Add someone"
            align="end"
            items={[
              ...others.map((p) => ({
                id: p.id,
                label: p.name,
                glyph: <Avatar name={p.name} size={16} />,
              })),
              { id: "new", label: "New person", icon: PlusIcon },
            ]}
            onSelect={(id) =>
              id === "new"
                ? create()
                : void editDeals([deal.id], { personIds: [...deal.personIds, id] })
            }
            trigger={<IconButton icon={PlusIcon} label="Add someone" size="sm" />}
          />
        ) : (
          <IconButton icon={PlusIcon} label="New person" size="sm" onClick={create} />
        )}
      </h3>
      {inside.map((p) => (
        <div className="c-personline" key={p.id}>
          <Go to={`${BASE.person}/${p.id}`} className="c-person">
            <Avatar name={p.name} size={28} />
            <span>
              <b>{p.name}</b>
              <span className="fg-faint">
                {[p.role, p.decides ? "decides" : ""].filter(Boolean).join(", ")}
              </span>
            </span>
          </Go>
          {deal && !locked ? (
            <IconButton
              icon={XIcon}
              label={`Remove ${p.name} from the deal`}
              size="sm"
              onClick={() =>
                void editDeals([deal.id], {
                  personIds: deal.personIds.filter((id) => id !== p.id),
                })
              }
            />
          ) : null}
        </div>
      ))}
      {inside.length ? null : <p className="fg-faint">Nobody yet</p>}
    </section>
  );
}

export function DealsOf({ data }: Rec) {
  const { can, live, money, stage, setCreating } = useCrm();
  if (data.deal) return null;
  const company = { id: data.company.id, name: data.company.name };
  return (
    <section className="c-sec">
      <h3>
        Deals
        {can.write ? (
          <IconButton
            icon={PlusIcon}
            label="New deal"
            size="sm"
            onClick={() => setCreating({ kind: "deal", company })}
          />
        ) : null}
      </h3>
      {live(data.deals).map((deal) => {
        const at = stage(deal.stageId);
        return (
          <button
            type="button"
            key={deal.id}
            className="c-dealline"
            onClick={() => go(`${BASE.deal}/${deal.id}`)}
          >
            {at ? <StageMark stage={at} /> : null}
            <b>{deal.name}</b>
            <span className="fg-faint">{at?.name}</span>
            <span className="c-val">{money(deal.value)}</span>
          </button>
        );
      })}
      {data.deals.length ? null : <p className="fg-faint">No deal yet</p>}
    </section>
  );
}
