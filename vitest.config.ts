import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "apps/*/src/**/*.test.ts",
      "packages/*/src/**/*.test.ts",
      "examples/*/**/*.test.ts",
      "catalog/*/**/*.test.ts",
      "scripts/**/*.test.ts",
      "infra/src/**/*.test.ts",
    ],
    passWithNoTests: true,
  },
});
