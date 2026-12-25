import { csv, route } from "@stackforge/sdk";

export const exportGreetings = route(
  {
    name: "greetings.export",
    description: "Every greeting said, as a CSV file.",
    method: "GET",
    path: "/greetings.csv",
    access: "read",
  },
  (_, { greetings }) =>
    csv(greetings.each({ orderBy: { saidAt: "asc" } }), {
      filename: "greetings.csv",
      columns: { name: "Name", message: "Greeting", saidAt: "Said at" },
    }),
);
