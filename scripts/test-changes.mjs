// Estándar de calidad: dice si cambió algo de lo que dependen todos los tests de un grupo. Lo copia
// quality/sync.sh y no se edita en el repo; run-tests.mjs lo usa con --changed.
//
// `bun test --changed` sigue los imports de cada test pero no los de --preload: con un setup tocado no
// elegía ningún test (medido con Bun 1.5.0 en lupa el 2026-12-22).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const BUN_BINARY = "bun";
const SHARED_CONFIG_FILES = ["bunfig.toml", "package.json", "test.config.mjs"];

const lines = (command, commandArguments) =>
  execFileSync(command, commandArguments, { encoding: "utf8" }).split("\n").filter(Boolean);

const changedFiles = () => [
  ...lines("git", ["diff", "--name-only", "--relative", "HEAD"]),
  ...lines("git", ["ls-files", "--others", "--exclude-standard"]),
];

const filesReachedFrom = (preloads, workDirectory) => {
  const metafile = path.join(workDirectory, "preloads.json");
  execFileSync(BUN_BINARY, [
    "build",
    ...preloads,
    "--target=bun",
    "--packages=external",
    `--metafile=${metafile}`,
    `--outdir=${path.join(workDirectory, "preloads")}`,
  ]);
  return Object.keys(JSON.parse(readFileSync(metafile, "utf8")).inputs);
};

export const sharedFilesChanged = (preloads, workDirectory) => {
  const changed = new Set(changedFiles());
  return (
    changed.size > 0 &&
    [...SHARED_CONFIG_FILES, ...filesReachedFrom(preloads, workDirectory)].some((file) => changed.has(file))
  );
};
