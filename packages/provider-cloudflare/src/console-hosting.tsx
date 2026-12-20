/**
 * The Hosting page of an Organization: where its server is, chosen when it was created. The limits
 * of its plan are not enforced yet, so they are said as an empty state.
 */
import type { ReactNode } from "react";
import { Empty, Facts, Heading } from "./console-ui.tsx";
import { REGIONS, type Region } from "./region.tsx";

export function HostingPage({ region }: { region: Region }): ReactNode {
  const info = REGIONS[region];
  return (
    <>
      <Facts
        items={[
          ["Region", info.label],
          ["Where its data lives", info.about],
          [
            "Guarantee",
            info.jurisdiction === undefined
              ? "A preference, not a guarantee"
              : "Kept inside it: stored and run there",
          ],
          ["Servers", "One for this Organization"],
        ]}
      />
      <Heading title="Limits" />
      <Empty
        title="No limit enforced yet"
        text="The limits of the database, files and compute of its plan show here once they are applied."
        holds={["Database and files, against the plan", "Compute, and the monthly cap"]}
      />
    </>
  );
}
