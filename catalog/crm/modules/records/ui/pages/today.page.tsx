import { page } from "@stackforge/sdk";

import { App } from "../../../../shared/ui/app.tsx";

export const todayPage = page({ name: "today", path: "/", title: "Today", access: "read" }, App);
