import { fileURLToPath } from "node:url";

const resolveFromRoot = (relativePath) => fileURLToPath(new URL(`../${relativePath}`, import.meta.url));

await Bun.build({
  entrypoints: [
    resolveFromRoot("src/content/bridge.ts"),
    resolveFromRoot("src/content/inject.ts"),
    resolveFromRoot("src/content/design-overlay.ts"),
  ],
  outdir: resolveFromRoot("dist/content"),
  naming: "[name].[ext]",
  target: "browser",
  format: "iife",
  sourcemap: "linked",
});
