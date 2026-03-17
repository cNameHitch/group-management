import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90,
      include: ["src/**/*.ts"],
      exclude: ["src/__tests__/**"],
    },
  },
});
