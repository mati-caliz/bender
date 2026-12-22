// Estándar de calidad: dice si cambió algo de lo que dependen todos los tests de un grupo. Lo copia
// quality/sync.sh y no se edita en el repo; run-tests.mjs lo usa con --changed.
//
// `bun test --changed` sigue los imports de cada test pero no los de --preload: con un setup tocado no
// elegía ningún test (medido con Bun 1.5.0 en lupa el 2026-12-22).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { BUN_BINARY } from "./test-groups.mjs";

const SHARED_CONFIG_FILES = ["bunfig.toml", "package.json", "test.config.mjs"];

const lines = (command, commandArguments) =>
  execFileSync(command, commandArguments, { encoding: "utf8" }).split("\n").filter(Boolean);

const changedFiles = () => [
  ...lines("git", ["diff", "--name-only", "--relative", "HEAD"]),
  ...lines("git", ["ls-files", "--others", "--exclude-standard"]),
];

// Las rutas de los imports, relativas a la carpeta del paquete, como las escribe el empaquetador de Bun.
export const importGraphOf = (entries, workDirectory) => {
  const metafile = path.join(workDirectory, "imports.json");
  execFileSync(BUN_BINARY, [
    "build",
    ...entries,
    "--target=bun",
    "--packages=external",
    `--metafile=${metafile}`,
    `--outdir=${path.join(workDirectory, "imports")}`,
  ]);
  return JSON.parse(readFileSync(metafile, "utf8")).inputs;
};

export const filesReachedFrom = (entries, graph) => {
  const reached = new Set();
  const pending = entries.map((entry) => path.normalize(entry));
  while (pending.length > 0) {
    const file = pending.pop();
    if (!reached.has(file) && graph[file] !== undefined) {
      reached.add(file);
      pending.push(...graph[file].imports.map((imported) => imported.path));
    }
  }
  return [...reached];
};

export const sharedFilesChanged = (preloads, workDirectory) => {
  const changed = new Set(changedFiles());
  return (
    changed.size > 0 &&
    [
      ...SHARED_CONFIG_FILES,
      ...filesReachedFrom(preloads, importGraphOf(preloads, workDirectory)),
    ].some((file) => changed.has(file))
  );
};
