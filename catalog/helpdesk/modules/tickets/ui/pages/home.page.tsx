import { page } from "@stackforge/sdk";
import { navigate } from "@stackforge/sdk/pages";
import { useEffect } from "react";

/** Helpdesk opens on the person's own tickets. */
function Home() {
  useEffect(() => navigate("/my", { replace: true }), []);
  return null;
}

export const homePage = page({ name: "home", path: "/", title: "Helpdesk", access: "read" }, Home);
