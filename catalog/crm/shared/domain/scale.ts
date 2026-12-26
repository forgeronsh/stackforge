/** The steps of a chart's axis, from the top to 0: round figures that hold `most`. */
export function scale(most: number, parts = 3): number[] {
  const rough = Math.max(most, 1) / parts;
  const ten = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 1.5, 2, 2.5, 3, 4, 5, 8, 10].find((n) => n * ten >= rough) ?? 10) * ten;
  return Array.from({ length: parts + 1 }, (_, i) => step * (parts - i));
}
