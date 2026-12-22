// Estándar de calidad: lo que `bun test` carga primero cuando corre para la mutación (mutation-runner.mjs).
// Lo copia quality/sync.sh y no se edita en el repo.
//
// En la corrida inicial anota qué mutantes toca cada archivo de test; en la de un mutante, lo activa. Bun
// lo vuelve a cargar en cada archivo de test, con globales nuevos.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { afterAll, afterEach, beforeEach } from "vitest";

const startedAt = performance.now();
const { MUTATION_COVERAGE_DIRECTORY, MUTATION_ACTIVE_MUTANT, MUTATION_HIT_LIMIT } = process.env;
const testFile = path.relative(process.cwd(), Bun.main);

// Es el contrato del código que instrumenta Stryker: lee y escribe en este global.
globalThis.__stryker__ = {
  activeMutant: MUTATION_ACTIVE_MUTANT,
  ...(MUTATION_HIT_LIMIT === undefined ? {} : { hitCount: 0, hitLimit: Number(MUTATION_HIT_LIMIT) }),
};

if (MUTATION_COVERAGE_DIRECTORY !== undefined) {
  beforeEach(() => {
    globalThis.__stryker__.currentTestId = testFile;
  });
  afterEach(() => {
    globalThis.__stryker__.currentTestId = undefined;
  });
  afterAll(() => {
    const coverage = globalThis.__stryker__.mutantCoverage ?? { static: {}, perTest: {} };
    writeFileSync(
      path.join(MUTATION_COVERAGE_DIRECTORY, `${randomUUID()}.json`),
      JSON.stringify({ testFile, milliseconds: performance.now() - startedAt, coverage }),
    );
  });
}
