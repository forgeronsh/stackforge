import { createElement as h, Fragment, memo, useState, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { markupOf } from "./markup.ts";

const Line = ({ name, children }: { name: string; children?: ReactNode }) =>
  h("tr", null, h("td", { colSpan: 2, className: "a b" }, name), h("td", null, children));

it("writes what React writes", async () => {
  const document = h(
    Fragment,
    null,
    h(
      "h1",
      { id: "t", hidden: true, "aria-hidden": false, "data-n": 3, title: 'l’"été" <b>' },
      "A & B",
    ),
    h(
      "p",
      { style: { marginTop: 4, lineHeight: 1.5, "--x": 2, WebkitLineClamp: 2, color: undefined } },
      1,
      " ",
      0,
      null,
      false,
    ),
    h("p", { style: {}, onClick: () => {}, lang: "fr" }, ["x", h("br", { key: 1 })]),
    h("table", null, h("tbody", null, h(memo(Line), { name: "l'un" }, "12 €"))),
    h("label", { htmlFor: "i" }, h("i", { dangerouslySetInnerHTML: { __html: "<b>1</b>" } })),
    h(
      "svg",
      { viewBox: "0 0 1 1" },
      h("path", { strokeWidth: 2, fillRule: "evenodd", d: "M0 0" }),
      h("text", { textLength: 3, textAnchor: "end" }, "a"),
    ),
    h("style", null, "td > b { color: red }"),
  );
  expect((await markupOf(document)).html).toBe(renderToStaticMarkup(document));
});

it("waits for async components, and lists the images", async () => {
  const Logo = async () => h("img", { src: await Promise.resolve("logo.png"), alt: "" });
  const { html, images } = await markupOf([
    h(Logo as unknown as () => ReactNode, { key: 1 }),
    h("img", { key: 2, src: "data:image/png;base64,AA" }),
  ]);
  expect(html).toContain('<img src="logo.png" alt=""/>');
  expect([...images]).toEqual(["logo.png"]);
});

it("says what a document cannot have", async () => {
  const Counter = () => h("p", null, useState(1)[0]);
  await expect(markupOf(h(Counter))).rejects.toThrow("`Counter` uses a hook");
  await expect(markupOf({ a: 1 } as unknown as ReactNode)).rejects.toThrow("made of elements");
});
