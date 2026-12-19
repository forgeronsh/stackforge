import { z } from "zod";

/*
 * blocks/1: what an app sends to the Forgeron phone app. A screen is a tree of blocks, plain
 * JSON; the phone draws each block with a native control and holds no code of the app (App
 * Store rules 2.5.2 and 4.2). An action never runs on the phone: a block names an existing
 * `action()` of the app, and the host runs it with the person's rights and the audit.
 *
 * Every block has a `type` and an optional `key` (stable identity between two renders). A block
 * the phone does not know is drawn through its `fallback`, or skipped: a new block never breaks
 * an old phone.
 */

export const BLOCKS_FORMAT = "blocks/1";

const Key = z.string().min(1).max(64);

/** What happens when a person presses a block. */
export const ActionRef = z.union([
  z.strictObject({
    /** An `action()` of the app, `module.verb`. */
    run: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
    input: z.record(z.string(), z.unknown()).optional(),
    /** Ask first, with this sentence. */
    confirm: z.string().max(200).optional(),
    /** Screen to show again after the action: default, the current one. */
    then: z.enum(["refresh", "back", "none"]).optional(),
  }),
  z.strictObject({
    /** Another screen of the app, `module.name`. */
    go: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
  z.strictObject({ back: z.literal(true) }),
  z.strictObject({ open: z.url({ protocol: /^https$/ }) }),
]);
export type ActionRef = z.infer<typeof ActionRef>;

const Tone = z.enum(["neutral", "info", "success", "warning", "danger"]);
const Gap = z.enum(["none", "xs", "sm", "md", "lg", "xl"]);
const TextStyle = z.enum(["body", "caption", "title", "headline", "mono"]);

const common = { key: Key.optional() };

export type Block =
  | {
      type: "stack";
      key?: string;
      direction?: "vertical" | "horizontal";
      gap?: z.infer<typeof Gap>;
      align?: "start" | "center" | "end" | "stretch";
      children: Block[];
    }
  | { type: "card"; key?: string; onPress?: ActionRef; children: Block[] }
  | { type: "section"; key?: string; title?: string; footer?: string; children: Block[] }
  | { type: "list"; key?: string; children: Block[] }
  | {
      type: "row";
      key?: string;
      title: string;
      subtitle?: string;
      icon?: string;
      avatar?: string;
      badge?: { label: string; tone?: z.infer<typeof Tone> };
      trailing?: string;
      onPress?: ActionRef;
      /** Swipe actions, at most four. */
      swipe?: { label: string; tone?: z.infer<typeof Tone>; onPress: ActionRef }[];
    }
  | {
      type: "text";
      key?: string;
      value: string;
      style?: z.infer<typeof TextStyle>;
      tone?: z.infer<typeof Tone>;
    }
  | { type: "image"; key?: string; url: string; alt: string; ratio?: number }
  | { type: "icon"; key?: string; name: string; tone?: z.infer<typeof Tone> }
  | { type: "badge"; key?: string; label: string; tone?: z.infer<typeof Tone> }
  | { type: "avatar"; key?: string; name: string; url?: string }
  | { type: "divider"; key?: string }
  | { type: "spacer"; key?: string; size?: z.infer<typeof Gap> }
  | {
      type: "button";
      key?: string;
      label: string;
      variant?: "primary" | "secondary" | "plain" | "destructive";
      icon?: string;
      onPress: ActionRef;
    }
  | {
      type: "text_field";
      key?: string;
      name: string;
      label: string;
      value?: string;
      placeholder?: string;
      multiline?: boolean;
      required?: boolean;
    }
  | { type: "toggle"; key?: string; name: string; label: string; value?: boolean }
  | {
      type: "picker";
      key?: string;
      name: string;
      label: string;
      value?: string;
      options: { value: string; label: string }[];
    }
  | { type: "date_field"; key?: string; name: string; label: string; value?: string }
  | {
      type: "form";
      key?: string;
      /** Collected fields are sent as the action's `input`, by field name. */
      submit: { label: string; action: Extract<ActionRef, { run: string }> };
      children: Block[];
    }
  | {
      type: "banner";
      key?: string;
      message: string;
      tone?: z.infer<typeof Tone>;
      onPress?: ActionRef;
    }
  | {
      type: "empty";
      key?: string;
      title: string;
      message?: string;
      icon?: string;
      action?: { label: string; onPress: ActionRef };
    }
  | { type: "loading"; key?: string; label?: string }
  | {
      type: "metric";
      key?: string;
      label: string;
      value: string;
      delta?: string;
      tone?: z.infer<typeof Tone>;
    }
  | { type: "progress"; key?: string; value: number; label?: string };

const Children = z.lazy(() => z.array(BlockSchema).max(500));
const Press = ActionRef.optional();
const Text = z.string().max(2000);
const Short = z.string().max(200);

export const BlockSchema: z.ZodType<Block> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("stack"),
      ...common,
      direction: z.enum(["vertical", "horizontal"]).optional(),
      gap: Gap.optional(),
      align: z.enum(["start", "center", "end", "stretch"]).optional(),
      children: Children,
    }),
    z.strictObject({ type: z.literal("card"), ...common, onPress: Press, children: Children }),
    z.strictObject({
      type: z.literal("section"),
      ...common,
      title: Short.optional(),
      footer: Short.optional(),
      children: Children,
    }),
    z.strictObject({ type: z.literal("list"), ...common, children: Children }),
    z.strictObject({
      type: z.literal("row"),
      ...common,
      title: Short,
      subtitle: Short.optional(),
      icon: Short.optional(),
      avatar: Short.optional(),
      badge: z.strictObject({ label: Short, tone: Tone.optional() }).optional(),
      trailing: Short.optional(),
      onPress: Press,
      swipe: z
        .array(z.strictObject({ label: Short, tone: Tone.optional(), onPress: ActionRef }))
        .max(4)
        .optional(),
    }),
    z.strictObject({
      type: z.literal("text"),
      ...common,
      value: Text,
      style: TextStyle.optional(),
      tone: Tone.optional(),
    }),
    z.strictObject({
      type: z.literal("image"),
      ...common,
      url: z.url({ protocol: /^https$/ }),
      alt: Short,
      ratio: z.number().positive().max(10).optional(),
    }),
    z.strictObject({ type: z.literal("icon"), ...common, name: Short, tone: Tone.optional() }),
    z.strictObject({ type: z.literal("badge"), ...common, label: Short, tone: Tone.optional() }),
    z.strictObject({
      type: z.literal("avatar"),
      ...common,
      name: Short,
      url: z.url({ protocol: /^https$/ }).optional(),
    }),
    z.strictObject({ type: z.literal("divider"), ...common }),
    z.strictObject({ type: z.literal("spacer"), ...common, size: Gap.optional() }),
    z.strictObject({
      type: z.literal("button"),
      ...common,
      label: Short,
      variant: z.enum(["primary", "secondary", "plain", "destructive"]).optional(),
      icon: Short.optional(),
      onPress: ActionRef,
    }),
    z.strictObject({
      type: z.literal("text_field"),
      ...common,
      name: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
      label: Short,
      value: Text.optional(),
      placeholder: Short.optional(),
      multiline: z.boolean().optional(),
      required: z.boolean().optional(),
    }),
    z.strictObject({
      type: z.literal("toggle"),
      ...common,
      name: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
      label: Short,
      value: z.boolean().optional(),
    }),
    z.strictObject({
      type: z.literal("picker"),
      ...common,
      name: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
      label: Short,
      value: Short.optional(),
      options: z
        .array(z.strictObject({ value: Short, label: Short }))
        .min(1)
        .max(200),
    }),
    z.strictObject({
      type: z.literal("date_field"),
      ...common,
      name: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
      label: Short,
      value: z.iso.date().optional(),
    }),
    z.strictObject({
      type: z.literal("form"),
      ...common,
      submit: z.strictObject({
        label: Short,
        action: z.strictObject({
          run: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
          input: z.record(z.string(), z.unknown()).optional(),
          confirm: z.string().max(200).optional(),
          then: z.enum(["refresh", "back", "none"]).optional(),
        }),
      }),
      children: Children,
    }),
    z.strictObject({
      type: z.literal("banner"),
      ...common,
      message: Text,
      tone: Tone.optional(),
      onPress: Press,
    }),
    z.strictObject({
      type: z.literal("empty"),
      ...common,
      title: Short,
      message: Text.optional(),
      icon: Short.optional(),
      action: z.strictObject({ label: Short, onPress: ActionRef }).optional(),
    }),
    z.strictObject({ type: z.literal("loading"), ...common, label: Short.optional() }),
    z.strictObject({
      type: z.literal("metric"),
      ...common,
      label: Short,
      value: Short,
      delta: Short.optional(),
      tone: Tone.optional(),
    }),
    z.strictObject({
      type: z.literal("progress"),
      ...common,
      value: z.number().min(0).max(1),
      label: Short.optional(),
    }),
  ]),
) as z.ZodType<Block>;

/** A whole screen: what a `screen()` returns, after the framework wrapped it. */
export const ScreenSchema = z.strictObject({
  format: z.literal(BLOCKS_FORMAT),
  title: Short,
  /** Buttons at the right of the navigation bar, at most two. */
  toolbar: z
    .array(z.strictObject({ label: Short, icon: Short.optional(), onPress: ActionRef }))
    .max(2)
    .optional(),
  /** Pull to refresh runs this; default: render the screen again. */
  refreshable: z.boolean().optional(),
  blocks: z.array(BlockSchema).max(500),
});
export type Screen = z.infer<typeof ScreenSchema>;

/** What the author of `screen()` returns: the title and the blocks (the format is added). */
export type ScreenBody = Omit<Screen, "format">;

/** A body is valid, or throws a readable error naming the path of the first mistake. */
export function parseScreen(value: unknown): Screen {
  const result = ScreenSchema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const path = issue?.path.join(".") ?? "";
  throw new TypeError(`Invalid blocks/1 screen at \`${path}\`: ${issue?.message ?? "unknown"}`);
}
