import { message, z } from "@stackforge/sdk";
import { Deal } from "../domain/entities/deal.entity";

export const dealStale = message(
  { name: "deal-stale", payload: z.object({ deal: Deal }) },
  {
    email: ({ deal }) => ({
      subject: `Relance : ${deal.title}`,
      body: <p>Le deal {deal.title} n'a pas bougé depuis deux semaines.</p>,
    }),
    chat: ({ deal }) => ({ text: `*${deal.title}* attend depuis 14 jours` }),
    "in-app": ({ deal }) => ({ title: "Deal à relancer", link: `/deals/${deal.id}` }),
  },
);
