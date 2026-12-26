import { createElement as h } from "react";
import { expect, it } from "vitest";
import { z } from "zod";

import { PageNumber, TotalPages } from "./documents.ts";
import { action, app } from "./index.ts";
import { testApp } from "./testing.ts";

const billing = app({
  id: "moreau.billing",
  name: "Billing",
  modules: ["invoices"],
  resources: { blob: { maxSize: "5MB", types: ["application/pdf", "image/svg+xml"] } },
});
const Invoice = ({ number }: { number: string }) =>
  h(
    "main",
    null,
    h("img", { src: "logo.svg", alt: "", width: 40 }),
    h("h1", null, `Facture ${number}`),
  );
const write = action(
  {
    name: "invoices.write",
    description: "Writes an invoice.",
    access: "write",
    input: z.object({ number: z.string(), logo: z.boolean() }),
  },
  async ({ number, logo }, { documents, files }) => {
    if (logo)
      await files.put("logo.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>', {
        contentType: "image/svg+xml",
      });
    const info = await documents.pdf(h(Invoice, { number }), {
      save: `${number}.pdf`,
      footer: h("p", null, h(PageNumber), " / ", h(TotalPages)),
      title: `Facture ${number}`,
      language: "fr",
      archive: true,
      attachments: [
        {
          filename: "f.xml",
          content: "<F/>",
          contentType: "application/xml",
          relationship: "alternative",
        },
      ],
      metadata: { number },
    });
    const bytes = await files.get(`${number}.pdf`);
    return { type: info.contentType, head: new TextDecoder().decode(bytes?.slice(0, 5)) };
  },
);

it("writes a PDF from components, among the files of the app", async () => {
  const t = testApp({ app: billing, definitions: [write] });
  await expect(t.run(write, { number: "1", logo: false })).rejects.toThrow("does not exist");
  expect(await t.run(write, { number: "1", logo: true })).toEqual({
    type: "application/pdf",
    head: "%PDF-",
  });
});
