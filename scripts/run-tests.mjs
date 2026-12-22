// Estándar de calidad: corre los tests del paquete con `bun test`. Lo copia quality/sync.sh y no se
// edita en el repo: lo propio (setups, carpetas, variables) va en test.config.mjs.
//
//   node scripts/run-tests.mjs [--coverage] [--changed] [archivo...]
//
// Todo test corre en Node, salvo los que usan el DOM: esos son *.tsx aunque no tengan JSX y corren en
// jsdom. Los `*.db.test.ts` corren contra una base descartable. Bun no arma grupos con entornos
// distintos en una misma corrida, así que cada grupo es una corrida propia.
import { spawn } from "node:child_process";
import { existsSync, globSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { sharedFilesChanged } from "./test-changes.mjs";
import { collectCoverage, prepareCoverage } from "./test-coverage.mjs";
import { startTestDatabase } from "./test-database.mjs";

// Medido el 2026-11-09 en la web de gastronova: con 2 workers la suite tarda la mitad por un 18 % más de
// RAM. Con 3 se ocupaban 3 de los 4 núcleos que comparten los contenedores de producción. El tope por
// test cubre una corrida con el servidor cargado.
const TEST_WORKERS = 2;
const TEST_TIMEOUT_MS = 10_000;
const BUN_BINARY = "bun";
const CONFIG_FILE = "test.config.mjs";
const PRELOAD_FILE = "./scripts/test-preload.mjs";
const COVERAGE_FLAG = "--coverage";
const CHANGED_FLAG = "--changed";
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
};

const toRelativeImport = (file) => (file.startsWith("./") ? file : `./${file}`);

const findTests = (config, extensions) =>
  config.testRoots
    .flatMap((root) =>
      globSync(`${root}/**/*.${config.testSuffix}.${extensions}`, { exclude: IGNORED_FOLDERS }),
    )
    .sort();

const testGroups = (config) => {
  const isDatabaseTest = (file) => path.basename(file).includes(`.db.${config.testSuffix}.`);
  const nodeTests = findTests(config, "{ts,mjs}");
  return [
    {
      name: "node",
      files: nodeTests.filter((file) => !isDatabaseTest(file)),
      environment: "node",
      preloads: config.sharedSetupFiles,
    },
    {
      name: "dom",
      files: findTests(config, "tsx"),
      environment: "jsdom",
      preloads: [...config.sharedSetupFiles, ...config.domSetupFiles],
    },
    {
      name: "database",
      files: nodeTests.filter(isDatabaseTest),
      environment: "node",
      preloads: config.sharedSetupFiles,
      database: config.database,
    },
  ];
};

const run = (command, commandArguments, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, commandArguments, { stdio: "inherit", env: { ...process.env, ...env } });
    child.on("error", reject);
    child.on("exit", (code) => {
      resolve(code ?? 1);
    });
  });

const preloadsOf = (group) => [PRELOAD_FILE, ...group.preloads].map(toRelativeImport);

const bunArguments = (group, listFile, changed) => [
  "test",
  `--parallel=${TEST_WORKERS}`,
  `--timeout=${TEST_TIMEOUT_MS}`,
  `--environment=${group.environment}`,
  "--globals=vitest",
  "--only-failures",
  "--pass-with-no-tests",
  ...preloadsOf(group).flatMap((file) => ["--preload", file]),
  ...(changed ? [CHANGED_FLAG] : []),
  `--files-from=${listFile}`,
];

const runGroup = async (group, { workDirectory, onlyChanged, env }) => {
  const changed = onlyChanged && !sharedFilesChanged(preloadsOf(group), workDirectory);
  const listFile = path.join(workDirectory, `${group.name}.txt`);
  writeFileSync(listFile, group.files.map(toRelativeImport).join("\n"));
  const database = group.database === undefined ? undefined : await startTestDatabase(group.database);
  try {
    const databaseEnv = database === undefined ? {} : { TEST_DATABASE_URL: database.url };
    return await run(BUN_BINARY, bunArguments(group, listFile, changed), { ...env, ...databaseEnv });
  } finally {
    await database?.stop();
  }
};

const selectFiles = (group, requested) =>
  requested.length === 0
    ? group
    : {
        ...group,
        files: group.files.filter((file) =>
          requested.some((name) => file === name || file.startsWith(`${name}/`)),
        ),
      };

const readConfig = async () => {
  if (!existsSync(CONFIG_FILE)) {
    return DEFAULTS;
  }
  const { default: own } = await import(pathToFileURL(path.resolve(CONFIG_FILE)).href);
  return { ...DEFAULTS, ...own };
};

const config = await readConfig();
const flags = process.argv.slice(2).filter((argument) => argument.startsWith("--"));
const requested = process.argv
  .slice(2)
  .filter((argument) => !argument.startsWith("--"))
  .map((argument) => path.relative(process.cwd(), path.resolve(argument)));
const withCoverage = flags.includes(COVERAGE_FLAG);
const groups = testGroups(config)
  .map((group) => selectFiles(group, requested))
  .filter((group) => group.files.length > 0);

if (groups.length === 0) {
  process.stdout.write("No hay tests para correr.\n");
}

const workDirectory = mkdtempSync(path.join(tmpdir(), "run-tests-"));
const coverage = withCoverage ? prepareCoverage(config, workDirectory) : undefined;
try {
  let failed = false;
  for (const group of groups) {
    process.stdout.write(`tests ${group.name}: ${group.files.length} archivos\n`);
    const exitCode = await runGroup(group, {
      workDirectory,
      onlyChanged: flags.includes(CHANGED_FLAG),
      env: { ...config.env, ...coverage?.env },
    });
    failed ||= exitCode !== 0;
  }
  if (coverage !== undefined && !failed) {
    collectCoverage(coverage);
  }
  process.exitCode = failed ? 1 : 0;
} finally {
  rmSync(workDirectory, { recursive: true, force: true });
}
