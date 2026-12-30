import { defineConfig } from "tsdown";

// The build of the package for npm: ES modules and their declarations in build/. The workspace uses the source.
export default defineConfig({
  // The parts with no Node.js dependency are entry points of their own, so a browser can import them.
  entry: [
    "src/index.ts",
    "src/cli.ts",
    "src/robots.ts",
    "src/hours.ts",
    "src/html.ts",
    "src/classify.ts",
    "src/politeness.ts",
    "src/signals.ts",
    "src/urls.ts",
    "src/text.ts",
    "src/api.ts",
    "src/pinned.ts",
    "src/lookup.ts",
  ],
  // An import of an entry of this package by its name (for example in src/pinned.ts) stays an import. Thus no two entries
  // share a chunk, and the report of the API has the declarations of each entry in its own file.
  deps: { neverBundle: [/^polite-crawler\//] },
  outDir: "build",
  format: "esm",
  platform: "node",
  target: "node22",
  // A declaration map points at src/, and the package does not contain src/. Thus the build makes no declaration maps.
  dts: { sourcemap: false },
  sourcemap: true,
});
