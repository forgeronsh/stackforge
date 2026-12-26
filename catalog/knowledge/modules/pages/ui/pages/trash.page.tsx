// The pages deleted these last 30 days, to take back or to erase.
import { page } from "@stackforge/sdk";
import { useAction, type ResultOf } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { useState } from "react";

import { Loading, Nothing } from "../../../../shared/ui/bits.tsx";
import { ago } from "../../../../shared/ui/dates.ts";
import { useKept } from "../../../../shared/ui/kept.ts";
import { Shell } from "../../../../shared/ui/shell.tsx";
import { inWiki, titleOf, useWiki } from "../../../../shared/ui/wiki.tsx";
import type { erasePage } from "../../actions/erase-page.action.ts";
import type { restorePage } from "../../actions/restore-page.action.ts";
import type { trashPage } from "../../actions/trash-page.action.ts";
import type { trashedPages } from "../../queries/trashed-pages.query.ts";

type Gone = ResultOf<typeof trashedPages>[number];

function Trash() {
  const wiki = useWiki();
  const trashed = useKept<typeof trashedPages>("pages.trashed", {}, { live: "pages" });
  const restore = useAction<typeof restorePage>("pages.restore");
  const trash = useAction<typeof trashPage>("pages.trash");
  const erase = useAction<typeof erasePage>("pages.erase");
  const [erasing, setErasing] = useState<Gone | null>(null);
  const withUnder = ({ under }: Gone) =>
    under === 0 ? "" : `, with ${under} ${under === 1 ? "page" : "pages"}`;
  return (
    <Shell title={<b>Trash</b>}>
      {trashed.data === undefined ? (
        <Loading />
      ) : trashed.data.length === 0 ? (
        <Nothing
          scene="parts"
          title="The trash is empty"
          text="Deleted pages stay here for 30 days."
        />
      ) : (
        <div className="fg-ap-scroll">
          <div className="k-sp">
            <p className="k-help">Pages stay here for 30 days.</p>
            {trashed.data.map((gone) => (
              <div key={gone.id} className="fg-ap-row k-row">
                <span className="fg-ap-t">
                  {titleOf(gone)}
                  <span className="fg-faint">{withUnder(gone)}</span>
                </span>
                <span className="fg-ap-meta">
                  <span className="k-wide">{ago(gone.deletedAt)}</span>
                  <Button size="sm" variant="ghost" onClick={() => setErasing(gone)}>
                    Delete for good
                  </Button>
                  <Button
                    size="sm"
                    onClick={() =>
                      void wiki.attempt(
                        () => restore.run({ page: gone.id }),
                        `${titleOf(gone)} is back`,
                        () => trash.run({ page: gone.id }),
                      )
                    }
                  >
                    Restore
                  </Button>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {erasing ? (
        <Dialog
          title={`Delete ${titleOf(erasing)} for good?`}
          description={`Its text, its history and its files are lost${withUnder(erasing)}.`}
          onClose={() => setErasing(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setErasing(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={erase.pending}
                onClick={() =>
                  void wiki
                    .attempt(() => erase.run({ page: erasing.id }), "Deleted for good")
                    .then(() => setErasing(null))
                }
              >
                Delete for good
              </Button>
            </>
          }
        />
      ) : null}
    </Shell>
  );
}

export const trashPageScreen = page(
  { name: "trash", path: "/trash", title: "Trash", access: "read" },
  inWiki(Trash),
);
