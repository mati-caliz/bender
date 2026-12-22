// Estándar de calidad: corre los tests del paquete con `bun test`. Lo copia quality/sync.sh y no se
// edita en el repo: lo propio (setups, carpetas, variables) va en test.config.mjs.
//
//   node scripts/run-tests.mjs [--coverage] [--changed] [archivo...]
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { sharedFilesChanged } from "./test-changes.mjs";
import { collectCoverage, prepareCoverage } from "./test-coverage.mjs";
import { startTestDatabase } from "./test-database.mjs";
import {
  BUN_BINARY,
  groupArguments,
  preloadsOf,
  readTestConfig,
  TEST_WORKERS,
  testGroups,
  toRelativeImport,
} from "./test-groups.mjs";

const COVERAGE_FLAG = "--coverage";
const CHANGED_FLAG = "--changed";

const run = (command, commandArguments, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, commandArguments, { stdio: "inherit", env: { ...process.env, ...env } });
    child.on("error", reject);
    child.on("exit", (code) => {
      resolve(code ?? 1);
    });
  });

const bunArguments = (group, listFile, changed) => [
  "test",
  `--parallel=${TEST_WORKERS}`,
  ...groupArguments(group),
  "--pass-with-no-tests",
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

const config = await readTestConfig();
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
