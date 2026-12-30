// Estándar de calidad (QS-402, QS-403, QS-404): la mutación de TypeScript con Stryker. Lo copia
// quality/sync.sh como stryker.standard.mjs y no se edita en el repo: el stryker.config.mjs del repo
// sólo dice, si quiere, qué mutar. Los tests los corre mutation-runner.mjs con `bun test`.
//
// Lo que dejó el piloto de conseguilo: sin mutantes estáticos (cada uno corre la suite entera: eran
// el 33 % de los mutantes y el 93 % del tiempo), incremental para no repetir lo que no cambió, un
// dry run holgado porque el server se comparte, y el tope de tiempo en el script, no acá. Rinde unas
// 20 líneas por minuto, así que en los 75 minutos de la noche entran unas 1.500.
//
// Qué se muta:
// - MUTATION_FILES (separados por espacios o saltos de línea, cada uno archivo o archivo:inicio-fin):
//   sólo esos, o sólo esas líneas, sin lo que vive en una carpeta de tests ni los *.fixture.ts. Es la
//   mutación de lo cambiado que corre validate-changes (QS-403).
// - Si no, la lista del repo (mutate) o, sin lista, la lógica con test propio: un .ts versionado que no
//   es test ni declaración y que algún test importa, o que tiene un .test/.spec con su mismo camino
//   (al lado, en tests/ o en src/__tests__/, las tres formas que usan los repos). Mutar código sin
//   tests sólo dice que no hay tests. Esa lista se parte en tandas de SHARD_LINES líneas y MUTATION_ROUND (la nocturna lo pasa:
//   cuántas veces le tocó al paquete) elige cuál, cada una con su informe incremental: con el tiempo
//   se muta toda la lógica testeada.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { BunTestRunner } from "./scripts/mutation-runner.mjs";

const CONCURRENCY = 2;
const TEMP_DIR = ".stryker-tmp";
// Stryker copia el paquete a <temp>/sandbox-x: en un paquete de monorepo (apps/core-api de respondi) el
// tsconfig extiende ../../tsconfig.base.json y desde ahí ya no lo encuentra. La carpeta temporal va a la
// profundidad que deja la sandbox a la misma altura que el paquete, así las rutas relativas resuelven igual.
const PACKAGE_DEPTH_WITH_OWN_TEMP = 2;
const DRY_RUN_TIMEOUT_MINUTES = 20;
const REPORT_DIR = "reports/mutation";
const SHARD_LINES = 1500;
const TYPESCRIPT_SOURCE = /\.tsx?$/;
const NOT_LOGIC = /\.(test|spec|fixtures?)\.tsx?$|\.d\.ts$|\.stories\.tsx?$|\.config\.ts$/;
const TEST_FILE = /\.(test|spec)\.tsx?$/;
const TEST_FOLDER = /(^|\/)(tests?|testing|__tests__)\//;
const EVERY_TEST_FOLDER = /(^|\/)(tests?|testing|__tests__)\//g;
const SOURCE_FOLDER = "src/";
const NESTED_SOURCE_FOLDER = "/src/";
const UNIX_GIT_BINARY = "/usr/bin/git";
const WINDOWS_GIT_BINARY = "C:/Program Files/Git/cmd/git.exe";
const GIT_BINARY = process.platform === "win32" ? WINDOWS_GIT_BINARY : UNIX_GIT_BINARY;
const FILE_LIST_SEPARATOR = /\s+/;
const IMPORT_SPECIFIER = /(?:from|import)[\s(]*["']([^"']+)["']/g;
const SOURCE_ALIAS = "@/";
const RESOLVED_SUFFIXES = ["", ".ts", "/index.ts"];

const versionedFiles = () =>
  spawnSync(GIT_BINARY, ["ls-files", "--cached", "--others", "--exclude-standard", "*.ts", "*.tsx"], {
    encoding: "utf8",
  })
    .stdout.split("\n")
    .filter(Boolean);

const afterSourceFolder = (file) => {
  if (file.startsWith(SOURCE_FOLDER)) return file.slice(SOURCE_FOLDER.length);
  const nested = file.indexOf(NESTED_SOURCE_FOLDER);
  return nested === -1 ? file : file.slice(nested + NESTED_SOURCE_FOLDER.length);
};

const keyOf = (file) =>
  afterSourceFolder(file.replace(TEST_FILE, "").replace(/\.tsx?$/, "")).replace(EVERY_TEST_FOLDER, "$1");

const importedBy = (testFile) => {
  const directory = path.dirname(testFile);
  return [...readFileSync(testFile, "utf8").matchAll(IMPORT_SPECIFIER)]
    .map(([, specifier]) => specifier)
    .filter((specifier) => specifier.startsWith(".") || specifier.startsWith(SOURCE_ALIAS))
    .map((specifier) =>
      specifier.startsWith(SOURCE_ALIAS)
        ? path.join("src", specifier.slice(SOURCE_ALIAS.length))
        : path.join(directory, specifier),
    )
    .flatMap((resolved) => RESOLVED_SUFFIXES.map((suffix) => resolved.replace(/\.js$/, "") + suffix));
};

const testedLogicFiles = () => {
  const files = versionedFiles();
  const tests = files.filter((file) => TEST_FILE.test(file));
  const testedKeys = new Set(tests.map(keyOf));
  const imported = new Set(tests.flatMap(importedBy));
  return files
    .filter((file) => file.endsWith(".ts") && !NOT_LOGIC.test(file) && !TEST_FOLDER.test(file))
    .filter((file) => imported.has(file) || testedKeys.has(keyOf(file)))
    .sort();
};

const tempDirName = () => {
  const root = spawnSync(GIT_BINARY, ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
  const parts = path.relative(root, process.cwd()).split(path.sep).filter(Boolean);
  if (root === "" || parts.length < PACKAGE_DEPTH_WITH_OWN_TEMP) {
    return TEMP_DIR;
  }
  const anchor = path.join(root, ...parts.slice(0, parts.length - PACKAGE_DEPTH_WITH_OWN_TEMP));
  return path.relative(process.cwd(), path.join(anchor, `${TEMP_DIR}-${parts.join("-")}`));
};

const linesOf = (file) => readFileSync(file, "utf8").split("\n").length;

const shardsOf = (files) => {
  const shards = [[]];
  let linesInShard = 0;
  for (const file of files) {
    const lines = linesOf(file);
    if (linesInShard > 0 && linesInShard + lines > SHARD_LINES) {
      shards.push([]);
      linesInShard = 0;
    }
    shards.at(-1).push(file);
    linesInShard += lines;
  }
  return shards;
};

const LINE_RANGE = /:\d+-\d+$/;
const GLOB_CHARACTER = /[()[\]{}*?!]/;
const EVERY_GLOB_CHARACTER = /[()[\]{}*?!]/g;

// Stryker toma como glob una ruta con paréntesis o corchetes (las de Next: (public)/loyalty/[slug]) y no
// deja combinar un glob con un rango de líneas: ese archivo se muta entero, con cada carácter como clase.
const toStrykerPattern = (entry) => {
  const file = entry.replace(LINE_RANGE, "");
  return GLOB_CHARACTER.test(file)
    ? file.replace(EVERY_GLOB_CHARACTER, (character) => `[${character}]`)
    : entry;
};

const changedFiles = () => {
  const entries = (process.env.MUTATION_FILES ?? "").split(FILE_LIST_SEPARATOR).filter((entry) => {
    const file = entry.replace(LINE_RANGE, "");
    return (
      TYPESCRIPT_SOURCE.test(file) && !NOT_LOGIC.test(file) && !TEST_FOLDER.test(file) && existsSync(file)
    );
  });
  return [...new Set(entries.map(toStrykerPattern))];
};

const selection = (mutate) => {
  if (process.env.MUTATION_FILES !== undefined) {
    return { files: changedFiles(), incrementalName: null };
  }
  const shards = shardsOf(mutate ?? testedLogicFiles());
  const round = Number.parseInt(process.env.MUTATION_ROUND ?? "0", 10) || 0;
  const index = round % shards.length;
  return { files: shards[index], incrementalName: `incremental-${index + 1}-of-${shards.length}.json` };
};

// La mutación de lo cambiado no es incremental: Stryker guarda en el informe incremental los archivos
// de corridas anteriores aunque ya no se muten, y sus vivos seguían contando en el puntaje después
// de que un test nuevo los matara (conseguilo, 2026-11-16: 50 vivos que ya no existían).
const incrementalOptions = (incrementalName) =>
  incrementalName === null
    ? { incremental: false }
    : { incremental: true, incrementalFile: `${REPORT_DIR}/${incrementalName}` };

// Un arreglo de dependencias vacío no se puede matar: Stryker lo cambia por ["Stryker was here"], otro
// arreglo que tampoco cambia nunca entre renders, y el hook se comporta igual. Contaban como vivos
// (29 de los 129 arreglos vivos de la web de gastronova, 2026-11-17). Sólo los hooks de React que
// reciben dependencias: en uno propio el arreglo puede ser un dato.
const EMPTY_HOOK_DEPENDENCIES = "empty-hook-dependencies";
const HOOKS_WITH_DEPENDENCIES = new Set([
  "useCallback",
  "useEffect",
  "useImperativeHandle",
  "useInsertionEffect",
  "useLayoutEffect",
  "useMemo",
]);
const ARGUMENTS_WITH_DEPENDENCIES = 2;

const calledName = (callee) => (callee.type === "MemberExpression" ? callee.property.name : callee.name);

const isEmptyHookDependencies = ({ node, parent }) =>
  node.type === "ArrayExpression" &&
  node.elements.length === 0 &&
  parent?.type === "CallExpression" &&
  parent.arguments.length >= ARGUMENTS_WITH_DEPENDENCIES &&
  parent.arguments.at(-1) === node &&
  HOOKS_WITH_DEPENDENCIES.has(calledName(parent.callee));

// Bun no mira los tipos, así que Stryker no tiene que apagarlos: para hacerlo leía cada archivo del
// paquete, 48 segundos y un aviso por cada bloque compilado de atlas (2026-12-30).
const TEST_RUNNER = "bun";

export const strykerPlugins = [
  { kind: "TestRunner", name: TEST_RUNNER, factory: () => new BunTestRunner() },
  {
    kind: "Ignore",
    name: EMPTY_HOOK_DEPENDENCIES,
    value: {
      shouldIgnore: (nodePath) =>
        isEmptyHookDependencies(nodePath)
          ? "el arreglo de dependencias vacío es un mutante equivalente"
          : undefined,
    },
  },
];

/**
 * @param {{ mutate?: string[] }} options
 */
export function standardMutationConfig({ mutate } = {}) {
  const { files, incrementalName } = selection(mutate);
  return {
    testRunner: TEST_RUNNER,
    plugins: [fileURLToPath(import.meta.url)],
    ignorers: [EMPTY_HOOK_DEPENDENCIES],
    mutate: files,
    concurrency: CONCURRENCY,
    coverageAnalysis: "perTest",
    disableTypeChecks: false,
    ignoreStatic: true,
    ...incrementalOptions(incrementalName),
    dryRunTimeoutMinutes: DRY_RUN_TIMEOUT_MINUTES,
    reporters: ["clear-text", "json", "progress"],
    jsonReporter: { fileName: `${REPORT_DIR}/mutation.json` },
    tempDirName: tempDirName(),
    cleanTempDir: "always",
    thresholds: { high: 80, low: 60, break: null },
  };
}
