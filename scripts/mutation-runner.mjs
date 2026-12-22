// Estándar de calidad: el runner de Stryker para `bun test`. Lo copia quality/sync.sh y no se edita en el
// repo; lo registra stryker.standard.mjs.
//
// Stryker no tiene runner oficial de Bun y el de la comunidad (@hughescr/stryker-bun-runner 1.9.0) importa
// los archivos mutados antes que los tests: un vi.mock de lo que esos archivos importan ya no llega, y lo
// usan más de mil archivos de test. Éste anota qué mutantes toca cada archivo de test y corre cada mutante
// en un proceso nuevo, sólo con los archivos que lo tocan.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { filesReachedFrom, importGraphOf } from "./test-changes.mjs";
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

const MUTATION_PRELOAD = "./scripts/mutation-preload.mjs";
const HIT_LIMIT_MESSAGE = "Stryker: Hit count limit reached";
const REPORTED_OUTPUT_CHARACTERS = 4000;

const PACKAGE_DIRECTORY = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Stryker copia sólo el paquete: un test que lee algo de una carpeta hermana (los casos de shared/ en
// gastronova) no lo encuentra. En un paquete que no es la raíz del repo, las hermanas van enlazadas.
const linkSiblingFolders = () => {
  if (process.cwd() === PACKAGE_DIRECTORY || existsSync(path.join(PACKAGE_DIRECTORY, ".git"))) {
    return;
  }
  const sandboxParent = path.dirname(process.cwd());
  const packageParent = path.dirname(PACKAGE_DIRECTORY);
  for (const name of readdirSync(packageParent)) {
    if (name === path.basename(PACKAGE_DIRECTORY) || name.startsWith(".")) continue;
    try {
      symlinkSync(path.join(packageParent, name), path.join(sandboxParent, name));
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
};

const killTree = (child) => {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
};

const readCoverage = (directory) =>
  readdirSync(directory).map((name) => JSON.parse(readFileSync(path.join(directory, name), "utf8")));

const mergeCoverage = (reports) => {
  const merged = { static: {}, perTest: {} };
  for (const { coverage } of reports) {
    for (const [mutant, hits] of Object.entries(coverage.static)) {
      merged.static[mutant] = (merged.static[mutant] ?? 0) + hits;
    }
    Object.assign(merged.perTest, coverage.perTest);
  }
  return merged;
};

// Bun escribe el nombre del archivo antes que sus fallas, y con --bail corta en la primera.
const failedFile = (output, files) =>
  output
    .split("\n")
    .map((line) => line.trim().replace(/:$/, ""))
    .findLast((line) => files.includes(line)) ?? files[0];

const splitFiles = (groups, belongs) =>
  groups
    .map((group) => ({ ...group, files: group.files.filter((file) => belongs(file)) }))
    .filter((group) => group.files.length > 0);

// El test que mata a un mutante casi siempre está al lado del archivo mutado: corriendo primero esos, los
// cientos que sólo lo cargan de paso (un setup que toca la base offline) quedan para los que sobreviven.
const nearestFirst = (groups, mutatedFile) => {
  const mutatedDirectory = path.dirname(path.relative(process.cwd(), mutatedFile));
  const isNear = (file) => path.dirname(file) === mutatedDirectory;
  return [...splitFiles(groups, isNear), ...splitFiles(groups, (file) => !isNear(file))];
};

export class BunTestRunner {
  #running = new Set();
  #workDirectory = mkdtempSync(path.join(tmpdir(), "mutation-runner-"));
  #database;
  #groups = [];
  #env = {};

  capabilities() {
    return { reloadEnvironment: true };
  }

  async init() {
    linkSiblingFolders();
    const config = await readTestConfig();
    this.#env = config.env;
    this.#groups = testGroups(config).filter((group) => group.files.length > 0);
  }

  async dryRun({ files, timeout }) {
    const coverageDirectory = mkdtempSync(path.join(this.#workDirectory, "coverage-"));
    for (const group of this.#relatedGroups(files ?? [])) {
      const result = await this.#run(group, {
        flags: [`--parallel=${TEST_WORKERS}`],
        env: { MUTATION_COVERAGE_DIRECTORY: coverageDirectory },
        timeout,
      });
      if (result.timedOut) {
        return { status: "timeout" };
      }
      if (result.exitCode !== 0) {
        return { status: "error", errorMessage: result.output };
      }
    }
    const reports = readCoverage(coverageDirectory);
    return {
      status: "complete",
      tests: reports.map(({ testFile, milliseconds }) => ({
        id: testFile,
        name: testFile,
        fileName: path.resolve(testFile),
        timeSpentMs: milliseconds,
        status: "success",
      })),
      mutantCoverage: mergeCoverage(reports),
    };
  }

  async mutantRun({ activeMutant, sandboxFileName, testFilter, timeout, hitLimit }) {
    const deadline = Date.now() + timeout;
    const covering = splitFiles(this.#groups, (file) => testFilter?.includes(file) ?? true);
    const groups = nearestFirst(covering, sandboxFileName);
    const env = {
      MUTATION_ACTIVE_MUTANT: activeMutant.id,
      ...(hitLimit === undefined ? {} : { MUTATION_HIT_LIMIT: String(hitLimit) }),
    };
    let nrOfTests = 0;
    for (const group of groups) {
      nrOfTests += group.files.length;
      const result = await this.#run(group, {
        flags: ["--isolate", "--bail"],
        env,
        timeout: deadline - Date.now(),
      });
      if (result.timedOut || result.output.includes(HIT_LIMIT_MESSAGE)) {
        return { status: "timeout" };
      }
      if (result.exitCode === null) {
        return { status: "error", errorMessage: result.output };
      }
      if (result.exitCode !== 0) {
        return {
          status: "killed",
          killedBy: [failedFile(result.output, group.files)],
          failureMessage: result.output,
          nrOfTests,
        };
      }
    }
    return { status: "survived", nrOfTests };
  }

  async dispose() {
    for (const child of this.#running) {
      killTree(child);
    }
    await this.#database?.stop();
    rmSync(this.#workDirectory, { recursive: true, force: true });
  }

  // Los tests que no llegan a ningún archivo mutado no aportan: en gastronova son casi todos.
  #relatedGroups(mutatedFiles) {
    const mutated = new Set(mutatedFiles.map((file) => path.relative(process.cwd(), file)));
    if (mutated.size === 0) {
      return this.#groups;
    }
    return this.#groups
      .map((group) => {
        const graph = importGraphOf([...preloadsOf(group), ...group.files], this.#workDirectory);
        const reaches = (entries) => filesReachedFrom(entries, graph).some((file) => mutated.has(file));
        return reaches(preloadsOf(group))
          ? group
          : { ...group, files: group.files.filter((file) => reaches([file])) };
      })
      .filter((group) => group.files.length > 0);
  }

  async #databaseEnv(group) {
    if (group.database === undefined) {
      return {};
    }
    this.#database ??= await startTestDatabase(group.database);
    return { TEST_DATABASE_URL: this.#database.url };
  }

  async #run(group, { flags, env, timeout }) {
    const listFile = path.join(this.#workDirectory, "files.txt");
    writeFileSync(listFile, group.files.map(toRelativeImport).join("\n"));
    const databaseEnv = await this.#databaseEnv(group);
    return await new Promise((resolve, reject) => {
      const child = spawn(
        BUN_BINARY,
        ["test", ...flags, ...groupArguments(group, [MUTATION_PRELOAD]), `--files-from=${listFile}`],
        {
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, ...this.#env, ...databaseEnv, ...env },
        },
      );
      this.#running.add(child);
      let output = "";
      let timedOut = false;
      const collect = (chunk) => {
        output = (output + chunk).slice(-REPORTED_OUTPUT_CHARACTERS);
      };
      child.stdout.setEncoding("utf8").on("data", collect);
      child.stderr.setEncoding("utf8").on("data", collect);
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
      }, timeout);
      child.on("error", reject);
      child.on("close", (exitCode) => {
        clearTimeout(timer);
        this.#running.delete(child);
        resolve({ exitCode, output, timedOut });
      });
    });
  }
}
