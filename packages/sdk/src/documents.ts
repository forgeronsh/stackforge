/**
 * What a document of `ctx.documents.pdf` draws beside the elements of HTML: the number of the page, in its
 * `header` and its `footer`.
 */
import { createElement, type ReactElement } from "react";

/** The number of this page. */
export const PageNumber = (): ReactElement => createElement("span", { className: "pageNumber" });

/** How many pages the document has. */
export const TotalPages = (): ReactElement => createElement("span", { className: "totalPages" });
