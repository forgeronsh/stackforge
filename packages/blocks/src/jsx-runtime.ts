import { blocksOf, type Child } from "./components.ts";
import type { Block } from "./schema.ts";

/*
 * The JSX runtime of `screen()` files: `"jsx": "react-jsx"` with `"jsxImportSource":
 * "@stackforge/blocks"`. An element is the block its component returns; there is no virtual DOM.
 */

type Component<P> = (props: P) => Block;

function jsx<P extends { children?: Child }>(
  component: Component<P>,
  props: P,
  key?: string,
): Block {
  const block = component(props);
  return key === undefined ? block : ({ ...block, key } as Block);
}
export { jsx, jsx as jsxs, jsx as jsxDEV };
export const Fragment = (props: { children?: Child }): Block => ({
  type: "stack",
  children: blocksOf(props.children),
});

export namespace JSX {
  export type Element = Block;
  export interface ElementChildrenAttribute {
    children: {};
  }
  export interface IntrinsicElements {}
}
