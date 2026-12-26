// Import companies: the file, its columns, those already here. One question at a time.
import { ArrowLeft01Icon } from "@forgeron/icons";
import { Link, query } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { DropZone } from "@stackforge/ui/drop-zone";
import { Progress } from "@stackforge/ui/marks";
import { StepsBar } from "@stackforge/ui/trame-marks";
import { useState } from "react";

import type { matchCompanies } from "../../modules/records/index.ts";
import { decodeText, parseCsv } from "../domain/csv.ts";
import { chunks, guess, toRow } from "../domain/import-rows.ts";
import {
  Columns,
  companies,
  Duplicates,
  Refused,
  type Choice,
  type Match,
  type Report,
  type Sheet,
} from "./import-steps.tsx";
import { Page } from "./page.tsx";
import { ic, Nothing } from "./parts.tsx";
import { go, useCrm } from "./store.tsx";

const MOST_ROWS = 10_000;
/** What one call takes: its input goes in the address of the query. */
const MATCH_AT_ONCE = 40;
const IMPORT_AT_ONCE = 200;
async function read(file: File): Promise<Sheet> {
  const [heads, ...rows] = parseCsv(decodeText(await file.arrayBuffer()));
  if (!heads || !rows.length) throw new Error("This file has no line under its first one.");
  if (rows.length > MOST_ROWS)
    throw new Error(`This file has ${rows.length.toLocaleString("en-US")} rows: 10,000 at most.`);
  return { file: file.name, heads, rows };
}

export function ImportPage() {
  const { can, fields, act, say } = useCrm();
  const [step, setStep] = useState(0);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [targets, setTargets] = useState<string[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const added = fields.companies;
  const rows = sheet?.rows.map((cells) => toRow(cells, targets, added)) ?? [];
  const choiceOf = (row: number): Choice => choices[row] ?? "update";
  const skipped = matches.filter((m) => choiceOf(m.row) === "skip").length;

  const take = async (file: File | undefined) => {
    if (!file) return;
    setProblem(null);
    try {
      const next = await read(file);
      setSheet(next);
      setTargets(guess(next.heads, added));
      setStep(1);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "This file cannot be read.");
    }
  };
  const compare = async () => {
    setBusy(0);
    setProblem(null);
    const known: Match[] = [];
    let done = 0;
    try {
      for (const part of chunks(rows, MATCH_AT_ONCE)) {
        const asked = part.map(({ name, website, city }) => ({ name, website, city }));
        const from = done;
        const found = await query<typeof matchCompanies>("records.matchCompanies", { rows: asked });
        known.push(...found.map((m) => ({ ...m, row: m.row + from })));
        done += part.length;
        setBusy(done / rows.length);
      }
      setMatches(known);
      setChoices({});
      setStep(2);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The companies could not be compared.");
    }
    setBusy(null);
  };
  const run = async () => {
    const matchOf = new Map(matches.map((m) => [m.row, m]));
    const sent = rows
      .map((row, at) => ({ row, at, match: matchOf.get(at) }))
      .filter(({ at, match }) => !match || choiceOf(at) !== "skip");
    const total: Report = { created: 0, updated: 0, refused: [] };
    let done = 0;
    setBusy(0);
    for (const part of chunks(sent, IMPORT_AT_ONCE)) {
      const result = await act("records.importCompanies", {
        rows: part.map(({ row, at, match }) => ({
          ...row,
          ...(match && choiceOf(at) === "update" ? { id: match.id } : {}),
          apart: match !== undefined && choiceOf(at) === "new",
        })),
      });
      if (!result) {
        setBusy(null);
        const all = total.created + total.updated;
        setProblem(`The import stopped after ${companies(all)}. Import the file again to go on.`);
        return;
      }
      total.created += result.created;
      total.updated += result.updated;
      total.refused.push(
        ...result.refused.map((r) => ({ reason: r.reason, row: part[r.row]!.at + 2 })),
      );
      done += part.length;
      setBusy(done / sent.length);
    }
    setBusy(null);
    if (total.refused.length) return setReport(total);
    go("/companies");
    say(`${companies(total.created)} added, ${total.updated} updated`);
  };

  const crumbs = (
    <>
      <Link to="/companies">Companies</Link>
      <b>Import</b>
    </>
  );
  if (!can.manage)
    return (
      <Page title={crumbs}>
        <Nothing
          scene="lost"
          title="Only managers import"
          text="Ask a manager of the CRM to bring this file in."
        />
      </Page>
    );
  return (
    <Page title={crumbs}>
      <div className="fg-ap-scroll">
        <div className="fg-ap-col c-import">
          {report ? (
            <Refused report={report} />
          ) : (
            <StepsBar steps={["File", "Columns", "Duplicates"]} current={step} />
          )}
          {report ? null : step === 0 ? (
            <DropZone
              onFiles={([file]) => void take(file)}
              onReject={() =>
                setProblem("Only a CSV file can be read. In Excel: File, Save as, CSV UTF-8.")
              }
              accept=".csv,.tsv,.txt,text/csv"
              multiple={false}
              title="Drop your file here"
              description="CSV, up to 10,000 companies, with the names of the columns on the first line"
              buttonLabel="Choose a file"
            />
          ) : step === 1 && sheet ? (
            <Columns sheet={sheet} targets={targets} setTargets={setTargets} />
          ) : (
            <Duplicates
              matches={matches}
              choiceOf={choiceOf}
              choose={(at, choice) =>
                setChoices((all) => ({
                  ...all,
                  ...Object.fromEntries(at.map((row) => [row, choice])),
                }))
              }
            />
          )}
          {problem ? (
            <p className="c-late" role="alert">
              {problem}
            </p>
          ) : null}
          {busy === null ? null : (
            <Progress
              label={step === 1 ? "Looking for companies already here" : "Importing"}
              value={busy}
              max={1}
              showValue
            />
          )}
          {step && !report ? (
            <div className="c-foot">
              <Button disabled={busy !== null} onClick={() => setStep(step - 1)}>
                {ic(ArrowLeft01Icon)}Back
              </Button>
              {step === 1 ? (
                <Button
                  variant="primary"
                  disabled={!targets.includes("name") || busy !== null}
                  onClick={() => void compare()}
                >
                  Continue
                </Button>
              ) : (
                <Button
                  variant="primary"
                  disabled={busy !== null || rows.length === skipped}
                  onClick={() => void run()}
                >
                  Import {companies(rows.length - skipped)}
                </Button>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </Page>
  );
}
