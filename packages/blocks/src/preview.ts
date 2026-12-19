import type { ActionRef, Block, Screen } from "./schema.ts";

/*
 * A phone-shaped HTML page of a screen, for `stackforge dev` and for tests. It is not the
 * phone: the controls are drawn with plain HTML and a neutral style, enough to check the
 * layout, the texts and the actions. Everything is escaped; the page holds no script.
 */

const esc = (value: unknown): string =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

function describe(action: ActionRef | undefined): string {
  if (action === undefined) return "";
  let text: string;
  if ("run" in action) text = `run ${action.run}`;
  else if ("go" in action) text = `go ${action.go}`;
  else if ("back" in action) text = "back";
  else text = `open ${action.open}`;
  return ` title="${esc(text)}" data-action="${esc(text)}"`;
}

function many(blocks: readonly Block[]): string {
  return blocks.map(one).join("");
}

function one(block: Block): string {
  const tone = (t?: string) => ` data-tone="${esc(t ?? "neutral")}"`;
  switch (block.type) {
    case "stack":
      return `<div class="stack ${block.direction ?? "vertical"}" data-gap="${esc(block.gap ?? "md")}">${many(block.children)}</div>`;
    case "card":
      return `<div class="card"${describe(block.onPress)}>${many(block.children)}</div>`;
    case "section":
      return `<section>${block.title ? `<h3>${esc(block.title)}</h3>` : ""}${many(block.children)}${block.footer ? `<p class="caption">${esc(block.footer)}</p>` : ""}</section>`;
    case "list":
      return `<div class="list">${many(block.children)}</div>`;
    case "row":
      return `<div class="row"${describe(block.onPress)}><div class="grow"><b>${esc(block.title)}</b>${block.subtitle ? `<div class="caption">${esc(block.subtitle)}</div>` : ""}</div>${block.badge ? `<span class="badge"${tone(block.badge.tone)}>${esc(block.badge.label)}</span>` : ""}${block.trailing ? `<span class="caption">${esc(block.trailing)}</span>` : ""}</div>`;
    case "text":
      return `<p class="text ${esc(block.style ?? "body")}"${tone(block.tone)}>${esc(block.value)}</p>`;
    case "image":
      return `<div class="image" role="img" aria-label="${esc(block.alt)}">${esc(block.alt)}</div>`;
    case "icon":
      return `<span class="icon"${tone(block.tone)}>[${esc(block.name)}]</span>`;
    case "badge":
      return `<span class="badge"${tone(block.tone)}>${esc(block.label)}</span>`;
    case "avatar":
      return `<span class="avatar">${esc(block.name.slice(0, 1).toUpperCase())}</span>`;
    case "divider":
      return "<hr>";
    case "spacer":
      return `<div class="spacer" data-gap="${esc(block.size ?? "md")}"></div>`;
    case "button":
      return `<button class="${esc(block.variant ?? "primary")}"${describe(block.onPress)}>${esc(block.label)}</button>`;
    case "text_field":
      return `<label>${esc(block.label)}<input name="${esc(block.name)}" value="${esc(block.value ?? "")}" placeholder="${esc(block.placeholder ?? "")}"></label>`;
    case "toggle":
      return `<label><input type="checkbox" name="${esc(block.name)}"${block.value ? " checked" : ""}> ${esc(block.label)}</label>`;
    case "picker":
      return `<label>${esc(block.label)}<select name="${esc(block.name)}">${block.options.map((o) => `<option value="${esc(o.value)}"${o.value === block.value ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select></label>`;
    case "date_field":
      return `<label>${esc(block.label)}<input type="date" name="${esc(block.name)}" value="${esc(block.value ?? "")}"></label>`;
    case "form":
      return `<form data-submit="${esc(block.submit.action.run)}">${many(block.children)}<button class="primary">${esc(block.submit.label)}</button></form>`;
    case "banner":
      return `<div class="banner"${tone(block.tone)}${describe(block.onPress)}>${esc(block.message)}</div>`;
    case "empty":
      return `<div class="empty"><b>${esc(block.title)}</b>${block.message ? `<p class="caption">${esc(block.message)}</p>` : ""}${block.action ? `<button class="secondary"${describe(block.action.onPress)}>${esc(block.action.label)}</button>` : ""}</div>`;
    case "loading":
      return `<p class="caption">${esc(block.label ?? "Loading")}…</p>`;
    case "metric":
      return `<div class="metric"><span class="caption">${esc(block.label)}</span><b>${esc(block.value)}</b>${block.delta ? `<span class="caption"${tone(block.tone)}>${esc(block.delta)}</span>` : ""}</div>`;
    case "progress":
      return `<progress value="${block.value}" max="1">${block.label ? esc(block.label) : ""}</progress>`;
  }
}

const STYLE = `body{margin:0;background:#e9e9ee;font:15px system-ui,sans-serif;display:flex;justify-content:center;padding:24px}
.phone{width:390px;min-height:700px;background:#fff;border-radius:36px;box-shadow:0 8px 40px #0003;overflow:hidden}
.bar{display:flex;justify-content:space-between;align-items:center;padding:20px 20px 8px;font-weight:700;font-size:20px}
.bar button{font-size:13px}.content{padding:8px 16px 24px}
.stack{display:flex}.stack.vertical{flex-direction:column}.stack.horizontal{flex-direction:row;align-items:center}
[data-gap=xs]{gap:2px}[data-gap=sm]{gap:6px}[data-gap=md]{gap:12px}[data-gap=lg]{gap:20px}[data-gap=xl]{gap:32px}
.card,.banner,.metric,.empty{border:1px solid #ddd;border-radius:12px;padding:12px}.empty{text-align:center}
.row{display:flex;align-items:center;gap:8px;padding:10px 0;border-bottom:1px solid #eee}.grow{flex:1}
.caption{color:#777;font-size:12px}.title{font-size:20px;font-weight:700}.headline{font-size:17px;font-weight:600}.mono{font-family:monospace}
.badge{border-radius:99px;padding:1px 8px;font-size:12px;background:#eee}.avatar{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;background:#ddd}
[data-tone=danger]{color:#c0392b}[data-tone=success]{color:#1e8449}[data-tone=warning]{color:#b9770e}[data-tone=info]{color:#2471a3}
button{border:0;border-radius:10px;padding:10px 14px;font:inherit}button.primary{background:#111;color:#fff}button.secondary{background:#eee}button.destructive{background:#c0392b;color:#fff}button.plain{background:none}
label{display:flex;flex-direction:column;gap:4px}input,select{padding:8px;border:1px solid #ccc;border-radius:8px;font:inherit}.image{background:#eee;border-radius:8px;padding:30px;text-align:center}`;

/** The complete HTML document of a screen. */
export function renderScreenHtml(screen: Screen): string {
  const toolbar = (screen.toolbar ?? [])
    .map((t) => `<button class="plain"${describe(t.onPress)}>${esc(t.label)}</button>`)
    .join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${esc(screen.title)}</title><style>${STYLE}</style><body><div class="phone"><div class="bar"><span>${esc(screen.title)}</span><span>${toolbar}</span></div><div class="content">${many(screen.blocks)}</div></div></body></html>`;
}
