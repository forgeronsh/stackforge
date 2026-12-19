import type { ActionRef, Block } from "./schema.ts";

/*
 * One function per block, usable as a TSX component or called directly. `children` is what
 * JSX gives (a block, an array, false or null: the last two are dropped), `key` is the stable
 * identity of the block.
 */

export type Child = Block | false | null | undefined | readonly Child[];

/** Blocks among children, in order; false, null and undefined (`cond && <X/>`) disappear. */
export function blocksOf(children: Child): Block[] {
  if (children === undefined || children === null || children === false) return [];
  if (Array.isArray(children)) return children.flatMap((child) => blocksOf(child as Child));
  return [children as Block];
}

type Variant<T extends Block["type"]> = Extract<Block, { type: T }>;
type Container<T extends Block["type"]> = Omit<Variant<T>, "type" | "children"> & {
  children?: Child;
};
type Leaf<T extends Block["type"]> = Omit<Variant<T>, "type">;

function container<T extends "stack" | "card" | "section" | "list" | "form">(type: T) {
  return (props: Container<T>): Variant<T> =>
    ({ ...props, type, children: blocksOf(props.children) }) as unknown as Variant<T>;
}

function leaf<T extends Exclude<Block["type"], "stack" | "card" | "section" | "list" | "form">>(
  type: T,
) {
  return (props: Leaf<T>): Variant<T> => ({ ...props, type }) as unknown as Variant<T>;
}

export const Stack = container("stack");
export const Card = container("card");
export const Section = container("section");
export const List = container("list");
export const Form = container("form");

export const Row = leaf("row");
export const Text = leaf("text");
export const Image = leaf("image");
export const Icon = leaf("icon");
export const Badge = leaf("badge");
export const Avatar = leaf("avatar");
export const Divider = leaf("divider");
export const Spacer = leaf("spacer");
export const Button = leaf("button");
export const TextField = leaf("text_field");
export const Toggle = leaf("toggle");
export const Picker = leaf("picker");
export const DateField = leaf("date_field");
export const Banner = leaf("banner");
export const Empty = leaf("empty");
export const Loading = leaf("loading");
export const Metric = leaf("metric");
export const Progress = leaf("progress");

/** The actions, as short helpers: `onPress={run("tasks.close", { id })}`. */
export function run(
  action: string,
  input?: Record<string, unknown>,
  options?: { confirm?: string; then?: "refresh" | "back" | "none" },
): ActionRef {
  return { run: action, ...(input && { input }), ...options };
}
export function go(screen: string, params?: Record<string, unknown>): ActionRef {
  return { go: screen, ...(params && { params }) };
}
export const back: ActionRef = { back: true };
export function open(url: string): ActionRef {
  return { open: url };
}
