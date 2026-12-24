/** Where `actual` differs from `expected`, as JSON-pointer-like paths; empty when it matches. */
export function mismatches(
  expected: unknown,
  actual: unknown,
  saved: Readonly<Record<string, unknown>> = {},
  path = "",
): string[] {
  if (expected === "<any>") return actual === undefined ? [`${path || "/"}: missing`] : [];
  if (expected === "<string>")
    return typeof actual === "string" ? [] : [`${path || "/"}: not a string`];
  if (typeof expected === "string" && expected.startsWith("$") && expected.slice(1) in saved)
    return mismatches(saved[expected.slice(1)], actual, saved, path);
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length)
      return [`${path || "/"}: expected ${expected.length} items, got ${JSON.stringify(actual)}`];
    return expected.flatMap((item, i) => mismatches(item, actual[i], saved, `${path}/${i}`));
  }
  if (expected !== null && typeof expected === "object") {
    if (actual === null || typeof actual !== "object" || Array.isArray(actual))
      return [`${path || "/"}: expected an object, got ${JSON.stringify(actual)}`];
    return Object.entries(expected).flatMap(([key, value]) =>
      mismatches(value, (actual as Record<string, unknown>)[key], saved, `${path}/${key}`),
    );
  }
  return Object.is(expected, actual)
    ? []
    : [`${path || "/"}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
}

/** `<x*1000>`: a thousand times `x`, to meet a limit without a file of its size. */
const REPEATED = /^<(.)\*(\d+)>$/;

/** Replaces each `$name` string by its saved value and each `<x*n>` by n times x, deeply. */
export function substitute(value: unknown, saved: Readonly<Record<string, unknown>>): unknown {
  const repeated = typeof value === "string" ? REPEATED.exec(value) : null;
  if (repeated !== null) return (repeated[1] ?? "").repeat(Number(repeated[2]));
  if (typeof value === "string" && value.startsWith("$") && value.slice(1) in saved)
    return saved[value.slice(1)];
  if (Array.isArray(value)) return value.map((item) => substitute(item, saved));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, saved)]));
  return value;
}

/** The value at a JSON pointer (`/result/cursor`). */
export function at(value: unknown, pointer: string): unknown {
  let current = value;
  for (const part of pointer.split("/").slice(1)) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[
      part.replaceAll("~1", "/").replaceAll("~0", "~")
    ];
  }
  return current;
}
