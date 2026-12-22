// Estándar de calidad: qué tests tiene el paquete, en qué entorno corre cada uno y con qué argumentos de
// `bun test`. Lo copia quality/sync.sh y no se edita en el repo. Lo usan run-tests.mjs y mutation-runner.mjs.
//
// Todo test corre en Node, salvo los que usan el DOM: esos son *.tsx aunque no tengan JSX y corren en
// jsdom. Los `*.db.test.ts` corren contra una base descartable. Bun no arma grupos con entornos
// distintos en una misma corrida, así que cada grupo es una corrida propia.
import { existsSync, globSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const BUN_BINARY = "bun";

// Medido el 2026-11-09 en la web de gastronova: con 2 workers la suite tarda la mitad por un 18 % más de
// RAM. Con 3 se ocupaban 3 de los 4 núcleos que comparten los contenedores de producción. El tope por
// test cubre una corrida con el servidor cargado.
export const TEST_WORKERS = 2;

const TEST_TIMEOUT_MS = 10_000;
const CONFIG_FILE = "test.config.mjs";
const PRELOAD_FILE = "./scripts/test-preload.mjs";
const IGNORED_FOLDERS = ["**/node_modules/**", "**/dist/**", "**/.next/**", "**/.stryker-tmp*/**"];

const DEFAULTS = {
  testRoots: ["src"],
  testSuffix: "test",
  sharedSetupFiles: [],
  domSetupFiles: [],
  coverageInclude: ["src/**/*.{ts,tsx}"],
  coverageExclude: [],
  env: {},
  database: undefined,
  isolation: "modules",
};

// Medido el 2026-12-22 con las suites completas: recargar los módulos y compartir el entorno global da
// el mismo resultado que un entorno nuevo por archivo y tarda 26 % menos en gastronova y 15 % en respondi.
// Un paquete que roza el techo de memoria pide "full" en test.config.mjs: el entorno compartido junta más.
const ISOLATION_FLAGS = { modules: "--isolate=modules", full: "--isolate" };

export const toRelativeImport = (file) => (file.startsWith("./") ? file : `./${file}`);

export const readTestConfig = async () => {
  if (!existsSync(CONFIG_FILE)) {
    return DEFAULTS;
  }
  const { default: own } = await import(pathToFileURL(path.resolve(CONFIG_FILE)).href);
  return { ...DEFAULTS, ...own };
};

const findTests = (config, extensions) =>
  config.testRoots
    .flatMap((root) =>
      globSync(`${root}/**/*.${config.testSuffix}.${extensions}`, { exclude: IGNORED_FOLDERS }),
    )
    .sort();

export const testGroups = (config) => {
  const isDatabaseTest = (file) => path.basename(file).includes(`.db.${config.testSuffix}.`);
  const nodeTests = findTests(config, "{ts,mjs}");
  return [
    {
      name: "node",
      isolation: config.isolation,
      files: nodeTests.filter((file) => !isDatabaseTest(file)),
      environment: "node",
      preloads: config.sharedSetupFiles,
    },
    {
      name: "dom",
      isolation: config.isolation,
      files: findTests(config, "tsx"),
      environment: "jsdom",
      preloads: [...config.sharedSetupFiles, ...config.domSetupFiles],
    },
    {
      name: "database",
      isolation: config.isolation,
      files: nodeTests.filter(isDatabaseTest),
      environment: "node",
      preloads: config.sharedSetupFiles,
      database: config.database,
    },
  ];
};

export const preloadsOf = (group) => [PRELOAD_FILE, ...group.preloads].map(toRelativeImport);

export const groupArguments = (group, extraPreloads = []) => [
  ISOLATION_FLAGS[group.isolation],
  `--timeout=${TEST_TIMEOUT_MS}`,
  `--environment=${group.environment}`,
  "--globals=vitest",
  "--only-failures",
  ...[...extraPreloads, ...preloadsOf(group)].flatMap((file) => ["--preload", file]),
];
