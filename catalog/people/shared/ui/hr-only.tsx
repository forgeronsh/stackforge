// A page of HR, opened by someone else from a link.
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import type { ComponentType } from "react";

import { Page } from "./shell.tsx";
import { useApp } from "./store.tsx";

export const hrOnly = (title: string, Body: ComponentType) =>
  function HrOnly() {
    if (useApp().hr) return <Body />;
    return (
      <Page title={title}>
        <EmptyView
          scene="search"
          title="This page is for HR"
          text="Your own file, your time off and your documents are in the menu."
        />
      </Page>
    );
  };
