// What stands around every page of People.
import { Toaster } from "@stackforge/ui/overlays";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import type { ComponentType, ReactNode } from "react";

import { AskDialog } from "./ask-dialog.tsx";
import { ChangeDialog } from "./change-dialog.tsx";
import { StoreContext, useStore } from "./store.tsx";

function Store({ children }: { children: ReactNode }) {
  const store = useStore();
  if (!store.ready)
    return (
      <div className="pp-wait">
        {store.error ? (
          <p className="pp-error">{store.error.message}</p>
        ) : (
          <PixelLoader label="Loading" />
        )}
      </div>
    );
  return (
    <StoreContext value={store}>
      {children}
      {store.wish ? <AskDialog wish={store.wish} /> : null}
      {store.planned ? <ChangeDialog planned={store.planned} /> : null}
    </StoreContext>
  );
}

/** A page, with around it the toasts, what People knows and the two dialogs opened from anywhere. */
export const inPeople = (Body: ComponentType) =>
  function InPeople() {
    return (
      <Toaster>
        <Store>
          <Body />
        </Store>
      </Toaster>
    );
  };
