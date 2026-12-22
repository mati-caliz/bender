import { watch } from "node:fs";
import { cp, rm } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";

const resolveFromRoot = (relativePath) => fileURLToPath(new URL(`../${relativePath}`, import.meta.url));

const WATCH_FLAG = "--watch";
const WATCHED_FOLDERS = ["src", "public"];
const REBUILD_DELAY_MS = 100;
const OUTPUT_FOLDER = resolveFromRoot("dist");
const PUBLIC_FOLDER = resolveFromRoot("public");
const HASHED_ASSET = "assets/[name]-[hash].[ext]";

const SHARED_OPTIONS = {
  outdir: OUTPUT_FOLDER,
  target: "browser",
  sourcemap: "linked",
};

const PAGE_OPTIONS = {
  ...SHARED_OPTIONS,
  format: "esm",
  minify: true,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
};

const buildInterface = () =>
  Bun.build({
    ...PAGE_OPTIONS,
    entrypoints: [resolveFromRoot("src/ui/index.html")],
    splitting: true,
    naming: { entry: "[name].[ext]", chunk: HASHED_ASSET, asset: HASHED_ASSET },
  });

// El manifiesto lo nombra: va sin hash.
const buildServiceWorker = () =>
  Bun.build({
    ...PAGE_OPTIONS,
    entrypoints: [resolveFromRoot("src/background/service-worker.ts")],
    naming: "assets/[name].[ext]",
  });

const buildContentScripts = () =>
  Bun.build({
    ...SHARED_OPTIONS,
    entrypoints: [
      resolveFromRoot("src/content/bridge.ts"),
      resolveFromRoot("src/content/inject.ts"),
      resolveFromRoot("src/content/design-overlay.ts"),
    ],
    naming: "content/[name].[ext]",
    format: "iife",
  });

const buildExtension = async () => {
  await rm(OUTPUT_FOLDER, { recursive: true, force: true });
  await Promise.all([
    cp(PUBLIC_FOLDER, OUTPUT_FOLDER, { recursive: true }),
    buildInterface(),
    buildServiceWorker(),
    buildContentScripts(),
  ]);
};

const rebuild = async () => {
  try {
    await buildExtension();
    console.log("Extensión compilada en dist/");
  } catch (error) {
    console.error(error);
  }
};

const watchSources = () => {
  let pendingBuild = Promise.resolve();
  let timer;
  const scheduleBuild = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      pendingBuild = pendingBuild.then(rebuild);
    }, REBUILD_DELAY_MS);
  };
  for (const folder of WATCHED_FOLDERS) {
    watch(resolveFromRoot(folder), { recursive: true }, scheduleBuild);
  }
  scheduleBuild();
};

if (process.argv.includes(WATCH_FLAG)) {
  watchSources();
} else {
  await buildExtension();
}
