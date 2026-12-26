// From the columns of a file to companies.
import { COMPANY_SIZES, COMPANY_TYPES } from "./choices.ts";

/** What a column can fill. `custom:<id>` is a field that a manager added. */
export const TARGETS = [
  {
    value: "name",
    label: "Company name",
    words: ["name", "company", "nom", "entreprise", "société", "account"],
  },
  {
    value: "website",
    label: "Website",
    words: ["website", "site", "domain", "url", "web", "site web"],
  },
  {
    value: "what",
    label: "What it does",
    words: ["activity", "description", "industry", "activité", "secteur"],
  },
  { value: "city", label: "City", words: ["city", "town", "ville"] },
  { value: "type", label: "Type", words: ["type", "status", "statut"] },
  { value: "size", label: "Size", words: ["size", "staff", "employees", "taille", "effectif"] },
] as const;

export interface ImportField {
  id: string;
  label: string;
  type: string;
  options?: string[] | undefined;
}
export interface ImportRow {
  name: string;
  website: string | null;
  what: string;
  city: string;
  type: (typeof COMPANY_TYPES)[number] | null;
  size: (typeof COMPANY_SIZES)[number] | null;
  custom: Record<string, string | number | boolean>;
}

const plain = (text: string) => text.trim().toLowerCase();

/** Where each column most likely goes; empty leaves it out. A target is given once. */
export function guess(heads: readonly string[], fields: readonly ImportField[]): string[] {
  const used = new Set<string>();
  return heads.map((head) => {
    const word = plain(head);
    const own = TARGETS.find(
      (t) => plain(t.label) === word || (t.words as readonly string[]).includes(word),
    );
    const field = fields.find((f) => plain(f.label) === word);
    const target = own?.value ?? (field ? `custom:${field.id}` : "");
    if (target === "" || used.has(target)) return "";
    used.add(target);
    return target;
  });
}

/** `12` people is `11-50`; a size written as the CRM writes it stays. */
export function sizeOf(text: string): ImportRow["size"] {
  const word = text.replace(/\s/g, "").replace(/[–—]/g, "-");
  const known = COMPANY_SIZES.find((size) => size === word);
  if (known) return known;
  const count = /^\d+$/.test(word) ? Number(word) : NaN;
  if (!(count > 0)) return null;
  return COMPANY_SIZES.find((size) => count <= Number(size.split("-")[1] ?? Infinity)) ?? "500+";
}

function custom(field: ImportField, text: string): string | number | boolean | undefined {
  if (field.type === "number") {
    const number = Number(text.replace(/[\s\u202f]/g, "").replace(",", "."));
    return Number.isFinite(number) ? number : undefined;
  }
  if (field.type === "boolean") return ["yes", "true", "1", "oui", "x"].includes(plain(text));
  if (field.type === "date") {
    const [, day, month, year] = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(text) ?? [];
    const iso = year ? `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}` : text;
    return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : undefined;
  }
  if (field.type === "choice") return field.options?.find((o) => plain(o) === plain(text));
  return text;
}

/** One line of the file, read with the target of each column. */
export function toRow(
  cells: readonly string[],
  targets: readonly string[],
  fields: readonly ImportField[],
): ImportRow {
  const at = (target: string) => cells[targets.indexOf(target)]?.trim() ?? "";
  const values: ImportRow["custom"] = {};
  for (const field of fields) {
    const text = at(`custom:${field.id}`);
    const value = text === "" ? undefined : custom(field, text);
    if (value !== undefined) values[field.id] = value;
  }
  return {
    name: at("name").slice(0, 200),
    website: at("website").slice(0, 200) || null,
    what: at("what").slice(0, 200),
    city: at("city").slice(0, 200),
    type: COMPANY_TYPES.find((type) => plain(type) === plain(at("type"))) ?? null,
    size: sizeOf(at("size")),
    custom: values,
  };
}

/** `[1, 2, 3]` by two is `[[1, 2], [3]]`. */
export const chunks = <T>(all: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, i) =>
    all.slice(i * size, (i + 1) * size),
  );
