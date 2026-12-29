import { defineConfig } from "vitest/config";

export default defineConfig({
  // the figures are React code that runs on Preact, as in astro.config.ts
  resolve: { alias: { react: "preact/compat" } },
  test: {
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
  },
});
