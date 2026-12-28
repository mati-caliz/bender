// Estándar de calidad: la cobertura de `bun test`, medida con Istanbul. Lo copia quality/sync.sh y no se
// edita en el repo. La de Bun no mide ramas ni cuenta los archivos que ningún test importa, y el estándar
// exige las dos cosas. Acá test-preload.mjs instrumenta el código a medida que se importa, cada
// archivo de test deja sus conteos y al final se juntan en los mismos informes que lee
// check-coverage.mjs (coverage-summary.json y coverage-final.json).
import { createHash } from "node:crypto";
import {
  existsSync,
  globSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";

import libCoverage from "istanbul-lib-coverage";
import { createInstrumenter } from "istanbul-lib-instrument";

const REPORT_DIRECTORY = "coverage";
const CACHE_DIRECTORY = "node_modules/.cache/test-coverage";
// Cambia cuando cambian las opciones de abajo, para no leer del caché lo instrumentado con las viejas.
const CACHE_VERSION = "1";
const SOURCES_FILE = "coverage-sources.json";
const HITS_DIRECTORY = "coverage-hits";
const ALWAYS_EXCLUDED = [
  "**/*.{test,spec}.{ts,tsx,mts,mjs}",
  "**/*.d.ts",
  "src/test/**",
  "**/lib/api/generated/**",
  "**/node_modules/**",
];

// Las copias del estándar no se miden en cada repo. Se reconocen por su encabezado y no por una lista de
// nombres: con la lista, cada script nuevo rompía la cobertura del paquete que mide scripts/.
const STANDARD_COPY_HEADER = /^(?:#!.*\n)?\/\/ Estándar de calidad/;
const isStandardCopy = (file) =>
  file.endsWith(".mjs") && STANDARD_COPY_HEADER.test(readFileSync(file, "utf8"));

export const COVERAGE_DIRECTORY_VARIABLE = "TEST_COVERAGE_DIRECTORY";
export const COVERAGE_VARIABLE = "__coverage__";

const instrumenter = createInstrumenter({
  esModules: true,
  compact: false,
  produceSourceMap: false,
  coverageVariable: COVERAGE_VARIABLE,
  coverageGlobalScope: "globalThis",
  coverageGlobalScopeFunc: false,
  parserPlugins: ["typescript", "jsx", "decorators-legacy", "importAttributes", "explicitResourceManagement"],
});
// En un .ts, `<T>(valor)` es una función genérica o una aserción, no JSX.
const typescriptInstrumenter = createInstrumenter({
  ...instrumenter.opts,
  parserPlugins: instrumenter.opts.parserPlugins.filter((plugin) => plugin !== "jsx"),
});

/** El código instrumentado y su mapa, guardados por contenido: cada archivo de test vuelve a importar todo. */
export const instrumentFile = (file) => {
  const source = readFileSync(file, "utf8");
  const key = createHash("sha256").update(`${CACHE_VERSION}\0${file}\0${source}`).digest("hex");
  const cached = path.join(CACHE_DIRECTORY, `${key}.json`);
  if (existsSync(cached)) {
    return JSON.parse(readFileSync(cached, "utf8"));
  }
  const chosen = file.endsWith(".tsx") ? instrumenter : typescriptInstrumenter;
  const code = chosen.instrumentSync(source, file);
  const instrumented = { code, map: chosen.lastFileCoverage() };
  mkdirSync(CACHE_DIRECTORY, { recursive: true });
  const partial = `${cached}.${process.pid}`;
  writeFileSync(partial, JSON.stringify(instrumented));
  renameSync(partial, cached);
  return instrumented;
};

export const readSources = (directory) =>
  new Set(JSON.parse(readFileSync(path.join(directory, SOURCES_FILE), "utf8")));

/** Sólo los conteos: el mapa de cada archivo ya está en el caché y repetirlo por test pesa cientos de MB. */
export const saveHits = (directory, name, fileCoverages) => {
  const hits = Object.values(fileCoverages).map(({ path: file, s, f, b }) => ({ file, s, f, b }));
  writeFileSync(path.join(directory, HITS_DIRECTORY, `${name}.json`), JSON.stringify(hits));
};

export const prepareCoverage = (config, directory) => {
  const sources = globSync(config.coverageInclude, {
    exclude: [...ALWAYS_EXCLUDED, ...config.coverageExclude],
  })
    .filter((file) => !isStandardCopy(file))
    .map((file) => path.resolve(file));
  writeFileSync(path.join(directory, SOURCES_FILE), JSON.stringify(sources));
  mkdirSync(path.join(directory, HITS_DIRECTORY), { recursive: true });
  return { directory, sources, env: { [COVERAGE_DIRECTORY_VARIABLE]: directory } };
};

export const collectCoverage = ({ directory, sources }) => {
  const total = libCoverage.createCoverageMap({});
  for (const file of sources) {
    total.addFileCoverage(instrumentFile(file).map);
  }
  const hitsDirectory = path.join(directory, HITS_DIRECTORY);
  for (const name of readdirSync(hitsDirectory)) {
    for (const { file, ...hits } of JSON.parse(readFileSync(path.join(hitsDirectory, name), "utf8"))) {
      total.addFileCoverage({ ...instrumentFile(file).map, ...hits });
    }
  }
  const summary = { total: total.getCoverageSummary().toJSON() };
  for (const file of total.files()) {
    summary[file] = total.fileCoverageFor(file).toSummary().toJSON();
  }
  rmSync(REPORT_DIRECTORY, { recursive: true, force: true });
  mkdirSync(REPORT_DIRECTORY, { recursive: true });
  writeFileSync(path.join(REPORT_DIRECTORY, "coverage-summary.json"), JSON.stringify(summary));
  writeFileSync(path.join(REPORT_DIRECTORY, "coverage-final.json"), JSON.stringify(total.toJSON()));
};
