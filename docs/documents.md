# PDF documents

An app writes PDFs from React components: an invoice, a contract, a report of thousands of lines.

```tsx
// modules/billing/actions/write-invoice.action.tsx
import { action, z } from "@stackforge/sdk";
import { PageNumber, TotalPages } from "@stackforge/sdk/documents";
import { Invoice } from "../documents/invoice.tsx";

export const writeInvoice = action(
  {
    name: "invoices.write",
    description: "Writes the PDF of an invoice.",
    access: "write",
    input: z.object({ id: z.string() }),
  },
  async ({ id }, { invoices, documents }) => {
    const invoice = await invoices.get(id);
    await documents.pdf(<Invoice invoice={invoice} />, {
      save: `invoices/${id}.pdf`,
      title: `Invoice ${invoice.number}`,
      language: "en",
      footer: (
        <p style={{ textAlign: "right" }}>
          <PageNumber /> / <TotalPages />
        </p>
      ),
    });
  },
);
```

- The components are functions, sync or async, without hooks. They return HTML, laid out with CSS: `style`,
  or a `<style>` in the document. Flexbox, grids and tables work; the head of a table comes back on every
  page.
- The PDF is kept among the app's files, under `save`, and `resources.blob` must accept
  `application/pdf`. The app gives it to a person as any other of its files.
- `<img src="logo.svg">` shows a file of the app, by its key. A document reaches no address on the
  Internet.
- `size` is `A4` without it, or `A3`, `A5`, `Letter`; `landscape` turns the page; `margin` is in
  millimetres. `header` and `footer` come back on every page.

The text is written in Forgeron Text. `fonts` gives others, files of the app (TTF, OTF, WOFF2), which `fontFamily`
then names. A character that no font draws, such as a Chinese one, is refused: it would be missing from the
page.

## Keep it for years

`archive: true` writes a PDF/A-3a, the format made for archives. It needs a `language`.
`attachments` puts text files inside the PDF:

```tsx
await documents.pdf(<Invoice invoice={invoice} />, {
  save: `invoices/${id}.pdf`,
  title: `Invoice ${invoice.number}`,
  language: "en",
  archive: true,
  attachments: [
    { filename: "data.xml", content: xml, contentType: "application/xml", relationship: "data" },
  ],
});
```

This is not yet a Factur-X invoice: the PDF does not carry the metadata that names it one.

## Test it

`testApp` writes the PDF for real, with the same engine: what is refused in production is refused in a test.
The same document gives the same file everywhere, but for its date.

## Limits

| | |
| --- | --- |
| HTML of the document | 4 MB |
| Header, footer | 64 KB each |
| Images and fonts | 100 of each, 16 MB in all |
| Attachments | 10, of 4 MB |

What cannot be drawn is refused with `CONFLICT`, one past a limit with `TOO_LARGE`. One document is written
at a time: for a batch, use a `trigger()` or a `workflow()`.
