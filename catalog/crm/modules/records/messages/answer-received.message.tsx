import { message, z } from "@stackforge/sdk";

/** For the owner of the deal or of the company: a customer waits for them. */
export const answerReceived = message(
  {
    name: "answer-received",
    description: "A customer answered an email sent from the CRM.",
    payload: z.object({ from: z.string(), about: z.string(), text: z.string(), link: z.string() }),
  },
  {
    "in-app": ({ from, about, text, link }) => ({
      title: `${from} answered about ${about}`.slice(0, 200),
      body: text.slice(0, 200),
      link,
    }),
  },
);
