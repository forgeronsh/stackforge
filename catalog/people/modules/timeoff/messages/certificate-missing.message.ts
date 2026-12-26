import { message, z } from "@stackforge/sdk";

export const certificateMissing = message(
  {
    name: "certificate-missing",
    description: "Asks someone for the certificate of a leave. It never says that they were sick.",
    payload: z.object({ from: z.string() }),
  },
  {
    "in-app": ({ from }) => ({
      title: `HR needs a document for your time off from ${from}`,
      link: "/time-off",
    }),
  },
);
