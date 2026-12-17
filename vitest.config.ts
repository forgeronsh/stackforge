import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "apps/*/src/**/*.test.ts",
      "packages/*/src/**/*.test.ts",
      "examples/*/**/*.test.ts",
      "scripts/**/*.test.ts",
    ],
    passWithNoTests: true,
  },
});
