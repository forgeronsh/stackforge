/** The domain of the project, free of any runtime: the first package to replace with real code. */
export function greet(name: string): string {
  const trimmed = name.trim();
  return trimmed === "" ? "Hello!" : `Hello, ${trimmed}!`;
}
