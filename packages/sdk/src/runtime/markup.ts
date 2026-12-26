import type { ReactNode } from "react";

/*
 * Components to HTML, for the documents an app writes (`ctx.documents.pdf`): what
 * `renderToStaticMarkup` gives, without shipping react-dom to every app, and with async
 * components. A document has no hook: it is written once.
 */

/** The HTML of a document, and the `src` of its images. */
export interface Markup {
  html: string;
  images: Set<string>;
}

interface Element {
  type: unknown;
  props: Record<string, unknown>;
}

const ELEMENTS = new Set([
  Symbol.for("react.transitional.element"),
  Symbol.for("react.element"),
] as unknown[]);
/** What wraps children and draws nothing. */
const WRAPPERS = new Set(
  ["fragment", "strict_mode", "profiler", "suspense"].map((name) => Symbol.for(`react.${name}`)),
) as Set<unknown>;

const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
/** The styles whose numbers are not lengths. */
const UNITLESS = new Set(
  (
    "animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth " +
    "boxFlex boxFlexGroup boxOrdinalGroup columnCount columns flex flexGrow flexPositive " +
    "flexShrink flexNegative flexOrder gridArea gridRow gridRowEnd gridRowSpan gridRowStart " +
    "gridColumn gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight " +
    "opacity order orphans scale tabSize widows zIndex zoom fillOpacity floodOpacity stopOpacity " +
    "strokeDasharray strokeDashoffset strokeMiterlimit strokeOpacity strokeWidth"
  ).split(" "),
);
/** The attributes of SVG that React writes in one word, but for those SVG writes so too. */
const DASHED =
  /^(?:alignment|baseline|clip|color|dominant|fill|flood|font|letter|lighting|marker|paint|pointer|shape|stop|stroke|text|vector|word)[A-Z]/;
const ONE_WORD = new Set([
  "clipPathUnits",
  "markerHeight",
  "markerUnits",
  "markerWidth",
  "textLength",
]);
const NAMES: Record<string, string> = {
  className: "class",
  htmlFor: "for",
  xlinkHref: "xlink:href",
};

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#x27;",
};
const escape = (text: string) => text.replaceAll(/[&<>"']/g, (c) => ESCAPES[c]!);
const dashed = (name: string) => name.replaceAll(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function css(style: Record<string, unknown>): string {
  const rules: string[] = [];
  for (const [name, value] of Object.entries(style)) {
    if (value === null || value === undefined || value === "" || typeof value === "boolean")
      continue;
    const own = name.startsWith("--");
    const plain = name.replace(/^(?:Webkit|Moz)(.)/, (_, first: string) => first.toLowerCase());
    const length = typeof value === "number" && value !== 0 && !own && !UNITLESS.has(plain);
    rules.push(`${own ? name : dashed(name)}:${String(value).trim()}${length ? "px" : ""}`);
  }
  return rules.join(";");
}

function attributes(props: Record<string, unknown>): string {
  let written = "";
  for (const [name, value] of Object.entries(props)) {
    if (name === "children" || name === "ref" || name === "dangerouslySetInnerHTML") continue;
    if (value === null || value === undefined) continue;
    if (typeof value === "function" || typeof value === "symbol") continue;
    const said = /^(?:aria|data)-/.test(name);
    if (value === false && !said) continue;
    const text =
      name === "style"
        ? css(value as Record<string, unknown>)
        : value === true && !said
          ? ""
          : String(value);
    if (name === "style" && text === "") continue;
    const kept = DASHED.test(name) && !ONE_WORD.has(name) ? dashed(name) : name;
    written += ` ${NAMES[name] ?? kept}="${escape(text)}"`;
  }
  return written;
}

/** Runs a component, and says of a hook what React does not outside of a page. */
async function run(component: (props: unknown) => unknown, props: unknown): Promise<unknown> {
  try {
    return await component(props);
  } catch (error) {
    if (error instanceof TypeError && /'use[A-Z]?\w*'/.test(error.message))
      throw new TypeError(
        `\`${component.name || "A component"}\` uses a hook: a document is written once, its components have none.`,
        { cause: error },
      );
    throw error;
  }
}

export async function markupOf(node: ReactNode): Promise<Markup> {
  const pieces: string[] = [];
  const images = new Set<string>();

  const write = async (value: unknown): Promise<void> => {
    if (value === null || value === undefined || typeof value === "boolean") return;
    if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
      pieces.push(escape(String(value)));
      return;
    }
    if (value instanceof Promise) return write(await value);
    if (typeof value === "object" && Symbol.iterator in value) {
      for (const one of value as Iterable<unknown>) await write(one);
      return;
    }
    if (typeof value !== "object" || !ELEMENTS.has((value as { $$typeof?: unknown }).$$typeof))
      throw new TypeError("A document is made of elements, text and lists of them.");
    await element(value as Element);
  };

  const element = async ({ type, props }: Element): Promise<void> => {
    if (typeof type === "string") return tag(type, props);
    if (WRAPPERS.has(type)) return write(props.children);
    // `memo` and `forwardRef` hold the component they wrap.
    let component = type as { type?: unknown; render?: unknown } | ((props: unknown) => unknown);
    while (typeof component === "object" && component !== null && "type" in component)
      component = component.type as typeof component;
    if (typeof component === "object" && component !== null && "render" in component)
      component = component.render as (props: unknown) => unknown;
    if (typeof component !== "function" || component.prototype?.isReactComponent !== undefined)
      throw new TypeError("The components of a document are functions, without context.");
    await write(await run(component, props));
  };

  const tag = async (name: string, props: Record<string, unknown>): Promise<void> => {
    if (name === "img" && typeof props.src === "string" && !props.src.startsWith("data:"))
      images.add(props.src);
    pieces.push(`<${name}${attributes(props)}${VOID.has(name) ? "/>" : ">"}`);
    if (VOID.has(name)) return;
    const raw = props.dangerouslySetInnerHTML as { __html?: unknown } | undefined;
    if (raw?.__html !== undefined) pieces.push(String(raw.__html));
    // The text of a `<style>` is not escaped in HTML; it only must not end it.
    else if (name === "style")
      pieces.push(
        [props.children]
          .flat()
          .join("")
          .replaceAll(/<\/(?=style)/gi, "<\\/"),
      );
    else await write(props.children);
    pieces.push(`</${name}>`);
  };

  await write(node);
  return { html: pieces.join(""), images };
}
