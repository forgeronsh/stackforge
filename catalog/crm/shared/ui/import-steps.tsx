// The questions of an import: where each column goes, what to do with what is already here.
import { Doc01Icon } from "@forgeron/icons";
import type { ResultOf } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Segmented } from "@stackforge/ui/controls";
import { SelectMenu } from "@stackforge/ui/overlays";

import type { matchCompanies } from "../../modules/records/index.ts";
import { TARGETS } from "../domain/import-rows.ts";
import { plural } from "./format.ts";
import { ic, Nothing } from "./parts.tsx";
import { go, useCrm } from "./store.tsx";

export type Match = ResultOf<typeof matchCompanies>[number];
export type Choice = "update" | "skip" | "new";
export interface Sheet {
  file: string;
  heads: string[];
  rows: string[][];
}
export interface Report {
  created: number;
  updated: number;
  refused: { row: number; reason: string }[];
}

export const companies = (n: number) => plural(n, "company", "companies");

export function Columns(props: {
  sheet: Sheet;
  targets: readonly string[];
  setTargets: (targets: string[]) => void;
}) {
  const { fields } = useCrm();
  const { sheet, targets, setTargets } = props;
  const options = [
    { value: "none", label: "Leave out" },
    ...TARGETS.map(({ value, label }) => ({ value: value as string, label: label as string })),
    ...fields.companies
      .filter((field) => field.type !== "person")
      .map((field) => ({ value: `custom:${field.id}`, label: field.label })),
  ];
  // A target taken by another column leaves that one.
  const set = (column: number, value: string) =>
    setTargets(targets.map((was, i) => (i === column ? value : was === value ? "" : was)));
  return (
    <section className="fg-ap-sec">
      <h2 className="fg-ap-sec-h">
        Where does each column go?
        <span className="c-h-end fg-faint c-file">
          {ic(Doc01Icon)}
          <span className="c-cut">{sheet.file}</span>, {plural(sheet.rows.length, "row")}
        </span>
      </h2>
      {sheet.heads.map((head, i) => (
        <div className="fg-ap-set" key={`${i}${head}`}>
          <div>
            <b>{head || `Column ${i + 1}`}</b>
            <small className="c-cut">{sheet.rows.find((row) => row[i])?.[i] ?? "Empty"}</small>
          </div>
          <SelectMenu
            label={`Field for ${head}`}
            value={targets[i] || "none"}
            onChange={(value) => set(i, !value || value === "none" ? "" : value)}
            options={options}
          />
        </div>
      ))}
      {targets.includes("name") ? null : (
        <p className="fg-faint">Choose the column that holds the names of the companies.</p>
      )}
    </section>
  );
}

const CHOICES = [
  { value: "update", label: "Update" },
  { value: "skip", label: "Skip" },
  { value: "new", label: "Add anyway" },
];
const asChoice = (value: string): Choice =>
  value === "skip" || value === "new" ? value : "update";
/** More than this and the page only offers one answer for all. */
const MOST_SHOWN = 100;

export function Duplicates(props: {
  matches: readonly Match[];
  choiceOf: (row: number) => Choice;
  choose: (rows: readonly number[], choice: Choice) => void;
}) {
  const { matches, choiceOf, choose } = props;
  if (!matches.length)
    return (
      <Nothing
        scene="done"
        title="All of them are new"
        text="None of these companies is in the CRM yet."
      />
    );
  const all = new Set(matches.map((m) => choiceOf(m.row)));
  return (
    <section className="fg-ap-sec">
      <div className="fg-ap-set">
        <h2 className="fg-ap-sec-h c-grow">
          {companies(matches.length)} {matches.length === 1 ? "is" : "are"} already here
        </h2>
        {matches.length > 1 ? (
          <Segmented
            label="What to do with all of them"
            size="sm"
            value={all.size === 1 ? [...all][0]! : ""}
            onChange={(value) =>
              choose(
                matches.map((m) => m.row),
                asChoice(value),
              )
            }
            options={CHOICES}
          />
        ) : null}
      </div>
      {matches.slice(0, MOST_SHOWN).map((m) => (
        <div className="fg-ap-set" key={m.row}>
          <Avatar name={m.name} size={28} />
          <div className="c-grow">
            <b>{m.name}</b>
            <small>
              {m.by === "website"
                ? `Same website, ${m.value}`
                : `Same name${m.value ? `, in ${m.value}` : ""}`}
            </small>
          </div>
          <Segmented
            label={`What to do with ${m.name}`}
            size="sm"
            value={choiceOf(m.row)}
            onChange={(value) => choose([m.row], asChoice(value))}
            options={CHOICES}
          />
        </div>
      ))}
      {matches.length > MOST_SHOWN ? (
        <p className="fg-faint">
          And {matches.length - MOST_SHOWN} more, that follow the choice made for all.
        </p>
      ) : null}
    </section>
  );
}

/** What was left out, and why: the file can be corrected and imported again. */
export function Refused({ report }: { report: Report }) {
  return (
    <section className="fg-ap-sec">
      <h2 className="fg-ap-sec-h">
        {companies(report.created)} added, {report.updated} updated,{" "}
        {plural(report.refused.length, "row")} left out
      </h2>
      {report.refused.slice(0, MOST_SHOWN).map((r) => (
        <div className="fg-ap-set" key={r.row}>
          <div>
            <b>Row {r.row}</b>
            <small>{r.reason}</small>
          </div>
        </div>
      ))}
      <div className="c-foot">
        <Button variant="primary" onClick={() => go("/companies")}>
          See the companies
        </Button>
      </div>
    </section>
  );
}
