// Estándar de calidad: lo que `bun test` carga antes de cada archivo de test, en todos los repos. Lo copia
// quality/sync.sh y no se edita en el repo; lo propio va en los setups de test.config.mjs.
import { randomUUID } from "node:crypto";
import process from "node:process";

import { plugin } from "bun";
import { afterAll } from "vitest";

import {
  COVERAGE_DIRECTORY_VARIABLE,
  COVERAGE_VARIABLE,
  instrumentFile,
  readSources,
  saveHits,
} from "./test-coverage.mjs";

// "server-only" sólo deja importarse con la condición react-server, la del bundle de servidor de Next.
// Los tests prueban justamente esos módulos: acá es un módulo vacío.
plugin({
  name: "standard:server-only-in-tests",
  setup: (build) => {
    build.module("server-only", () => ({ exports: {}, loader: "object" }));
  },
});

// Bun no pasa el loader cuando el import viene de vi.importActual.
const loaderOf = (file) => {
  if (file.endsWith(".tsx")) {
    return "tsx";
  }
  return file.endsWith(".ts") ? "ts" : "js";
};

const coverageDirectory = process.env[COVERAGE_DIRECTORY_VARIABLE];

if (coverageDirectory !== undefined) {
  const sources = readSources(coverageDirectory);
  plugin({
    name: "standard:coverage",
    setup: (build) => {
      build.onLoad({ filter: /\.(?:tsx?|mjs)$/ }, ({ path }) =>
        sources.has(path) ? { contents: instrumentFile(path).code, loader: loaderOf(path) } : undefined,
      );
    },
  });
  afterAll(() => {
    const fileCoverages = globalThis[COVERAGE_VARIABLE];
    if (fileCoverages !== undefined) {
      saveHits(coverageDirectory, randomUUID(), fileCoverages);
    }
  });
}
