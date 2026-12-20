export interface FormatBytesOptions {
  /**
   * `1000` (default) for storage and transfer, as drives and clouds count; `1024` for the size
   * of a file on a disk or in a form, as `File.size` is usually meant.
   */
  base?: 1000 | 1024;
}

/**
 * A size in bytes for people: `840 B`, `12 KB`, `3.1 MB`, `5 MB`. One decimal under 10 (none when
 * round), none above. A dash when the size is unknown.
 */
export function formatBytes(
  bytes: number | null | undefined,
  { base = 1000 }: FormatBytesOptions = {},
): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes < base) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / base;
  let unit = 0;
  while (value >= base && unit < units.length - 1) {
    value /= base;
    unit += 1;
  }
  const text = value >= 10 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1);
  return `${text} ${units[unit]}`;
}
