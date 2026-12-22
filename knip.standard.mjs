// Estándar de calidad: lo copia quality/sync.sh como knip.standard.mjs y no se edita en el repo.
// knip revisa archivos, exports y dependencias sin usar. La config del paquete (knip.config.js) lo
// arma con standardKnipConfig() y le suma sólo lo propio: las entradas que knip no descubre solo y
// lo generado.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

// lint.standard.mjs lo carga bun lint desde el bunfig.toml, no un import.
// El extractor de identificadores lo lanza scripts/check_identifiers.py, no un import ni un script
// del package.json. Sólo existe en la raíz del repo.
const IDENTIFIERS_EXTRACTOR = "scripts/identifiers.mjs";
// El tope de JS por ruta (QS-602) lo corre el Dockerfile después de next build. Sólo en apps de Next.
const ROUTE_JS_CHECK = "scripts/check-route-js.mjs";
// El ejecutable de una app de Next también lo compila el Dockerfile.
const NEXT_COMPILATION = "scripts/compile-next.mjs";
// Lo comparten compile-next.mjs y compile-server.mjs: en cada paquete hay uno solo y no usa todos sus exports.
const EXECUTABLE_COMPILER = "scripts/compile-executable.mjs";
// El preload de los tests se lo pasa scripts/run-tests.mjs a bun test, y lee test.config.mjs por su ruta.
const TEST_PRELOAD = "scripts/test-preload.mjs";
const TEST_CONFIG = "test.config.mjs";
// Lo carga mutation-runner.mjs en cada corrida de la mutación, también por su ruta.
const MUTATION_PRELOAD = "scripts/mutation-preload.mjs";
// Con un script `node --test`, knip ya toma como entrada todo test-*.mjs y declararlo de nuevo es un aviso.
const usesNodeTestRunner = () =>
  Object.values(JSON.parse(readFileSync("package.json", "utf8")).scripts ?? {}).some((script) =>
    script.includes("node --test"),
  );
// Los tests y los setups de test.config.mjs los abre run-tests.mjs por su ruta: nadie los importa.
const TEST_FILES = "**/*.{test,spec}.{ts,tsx,mts,mjs}";
const testConfig = existsSync(TEST_CONFIG)
  ? (await import(pathToFileURL(path.resolve(TEST_CONFIG)).href)).default
  : undefined;
const TEST_ENTRIES =
  testConfig === undefined
    ? []
    : [
        ...(testConfig.sharedSetupFiles ?? []),
        ...(testConfig.domSetupFiles ?? []),
        ...(usesNodeTestRunner() ? [] : [TEST_PRELOAD]),
      ];
// Dos nombres que knip lee como paquetes sin declarar: el módulo "vitest" viene adentro de Bun, y del
// testRunner "bun" de Stryker deduce un plugin de npm, cuando es el runner propio de mutation-runner.mjs.
// Y dos que sólo se usan por línea de comandos: jsdom con --environment y Stryker detrás de timeout.
const declaresJsdom = "jsdom" in (JSON.parse(readFileSync("package.json", "utf8")).devDependencies ?? {});
const TEST_DEPENDENCIES = [
  ...(testConfig === undefined ? [] : ["vitest"]),
  ...(existsSync("stryker.config.mjs") ? ["@stryker-mutator/bun-runner", "@stryker-mutator/core"] : []),
  ...(declaresJsdom ? ["jsdom"] : []),
];
const STANDARD_COPIES = [
  "lint.standard.mjs",
  ...[IDENTIFIERS_EXTRACTOR, ROUTE_JS_CHECK, NEXT_COMPILATION, EXECUTABLE_COMPILER, TEST_CONFIG, MUTATION_PRELOAD].filter((copy) =>
    existsSync(copy),
  ),
];

// El navegador pide el service worker de una PWA al registrarlo: nadie lo importa. Va sólo si el
// paquete tiene uno: una entrada sin coincidencias es un aviso de knip.
const SERVICE_WORKER = "public/sw.js";
const BROWSER_ENTRIES = existsSync(SERVICE_WORKER) ? [SERVICE_WORKER] : [];

// Los tipos que genera quality/openapi/generate-types.sh desde la spec (QS-501): se exportan todos
// aunque el front use una parte. Va sólo si el paquete los tiene: un ignore sin coincidencias es un aviso.
const OPENAPI_GENERATED = "src/lib/api/generated";
const GENERATED = existsSync(OPENAPI_GENERATED) ? [`${OPENAPI_GENERATED}/**`] : [];
// Ese script corre `bun run openapi-typescript` desde el front: la dependencia es del paquete
// aunque ningún archivo suyo la importe.
const GENERATOR_DEPENDENCIES = existsSync(OPENAPI_GENERATED) ? ["openapi-typescript"] : [];
// QS-209: el gate corre knip también con --production, que no cuenta los tests como uso: un archivo o
// export que sólo usa su test está muerto. En ese modo knip sólo mira los archivos de project marcados
// con «!», así que el patrón lleva el sufijo (vale en los dos modos), y suma las extensiones que compila
// algún plugin del paquete para seguir sus imports. Quedan afuera de producción, con «!…!», las
// carpetas de apoyo de los tests, los scripts, las copias del estándar y las configs de la raíz; lo
// propio de cada repo (scripts a mano, evals) va en nonProduction.
const PACKAGE_MANIFEST = "package.json";
const COMPILED_EXTENSIONS = {
  css: ["tailwindcss"],
  astro: ["astro"],
  mdx: ["@astrojs/mdx", "@mdx-js/react", "@next/mdx"],
  prisma: ["prisma", "@prisma/client"],
};
const CODE_EXTENSIONS = ["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"];
const declaredIn = (manifestPath) => {
  if (!existsSync(manifestPath)) {
    return [];
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
};
const workspaceManifests = () =>
  workspaceGlobs().flatMap((glob) => {
    const parent = glob.replace(/\/\*$/, "");
    if (parent === glob) {
      return [path.join(glob, PACKAGE_MANIFEST)];
    }
    return existsSync(parent)
      ? readdirSync(parent, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => path.join(parent, entry.name, PACKAGE_MANIFEST))
      : [];
  });
const projectExtensions = (directory) => {
  const declared = new Set(declaredIn(path.join(directory, PACKAGE_MANIFEST)));
  const compiled = Object.entries(COMPILED_EXTENSIONS)
    .filter(([, compilers]) => compilers.some((compiler) => declared.has(compiler)))
    .map(([extension]) => extension);
  return [...CODE_EXTENSIONS, ...compiled];
};
const NOT_PRODUCTION = [
  "**/test/**",
  "**/tests/**",
  "**/__tests__/**",
  "**/__mocks__/**",
  "**/__fixtures__/**",
  "**/testing/**",
  "**/test-doubles/**",
  "**/test-support.*",
  "**/*-fixtures.*",
  "**/*.fixture.*",
  "**/*.fixtures.*",
  "test-*.*",
  "e2e/**",
  "scripts/**",
  "**/tenant-leak.*",
  "*.standard.*",
  "vitest.setup.*",
];
const productionOnlyExclusion = (pattern) => `!${pattern}!`;
// En producción knip no toma como entrada la que descubre solo (src/index.ts de una app de Node): va
// marcada con «!». En modo normal sí la descubre y la misma línea es un aviso de entrada redundante, así
// que sólo se agrega cuando corre con --production.
const PRODUCTION_FLAG = "--production";
const NODE_ENTRY_CANDIDATES = ["src/index.ts", "src/main.ts", "src/server.ts", "index.ts", "main.ts"];
// En producción se busca código muerto: un export que también se usa en su archivo corre en la app
// aunque sólo el test lo importe de afuera. El modo normal sigue marcando los exports que no usa nadie.
const isProductionRun = () => process.argv.includes(PRODUCTION_FLAG);
const productionEntries = (directory = ".") =>
  isProductionRun()
    ? NODE_ENTRY_CANDIDATES.filter((candidate) => existsSync(path.join(directory, candidate))).map(
        (candidate) => `${candidate}!`,
      )
    : [];

// Un paquete que es raíz de un workspace (atlas) corre knip una vez para todos: ahí el project
// va por workspace, no arriba, o knip avisa que el de arriba no lo usa nadie.
const workspaceGlobs = () => JSON.parse(readFileSync(PACKAGE_MANIFEST, "utf8")).workspaces ?? [];

/**
 * productionEntry son entradas que en modo normal knip ya descubre (un script del package.json) pero que en
 * producción hay que marcar: sólo se suman con --production, para no dejar un aviso de redundante.
 *
 * @param {{ entry?: string[], productionEntry?: string[], ignore?: string[], ignoreDependencies?: string[], nonProduction?: string[] }} options
 */
export function standardKnipConfig({
  entry = [],
  productionEntry = [],
  ignore = [],
  ignoreDependencies = [],
  nonProduction = [],
} = {}) {
  const workspaceDirectories = workspaceManifests()
    .filter((manifest) => existsSync(manifest))
    .map((manifest) => path.dirname(manifest))
    .filter((directory) => directory !== ".");
  // Los patrones del repo van con la ruta desde la raíz; en un workspace cada uno pasa al suyo.
  const ownerOf = (pattern) =>
    workspaceDirectories.find((directory) => pattern.replace(/^!/, "").startsWith(`${directory}/`)) ?? ".";
  const within = (patterns, directory) =>
    patterns
      .filter((pattern) => ownerOf(pattern) === directory)
      .map((pattern) => (directory === "." ? pattern : pattern.replace(`${directory}/`, "")));
  const projectOf = (directory) => [
    `**/*.{${projectExtensions(directory).join(",")}}!`,
    ...[...NOT_PRODUCTION, ...within(nonProduction, directory)].map(productionOnlyExclusion),
  ];
  const productionOnly = isProductionRun() ? productionEntry.map((pattern) => `${pattern}!`) : [];
  const entriesOf = (directory) => [
    ...(directory === "." ? [...BROWSER_ENTRIES, ...TEST_ENTRIES] : []),
    ...productionEntries(directory),
    ...within([...productionOnly, ...entry], directory),
  ];
  const scopeOf = (directory) => {
    const entries = entriesOf(directory);
    return {
      ...(entries.length > 0 ? { entry: entries } : {}),
      // Por el plugin y no en entry, que reemplazaría las entradas que knip descubre solo.
      ...(testConfig === undefined ? {} : { vitest: { config: [], entry: [TEST_FILES] } }),
      project: projectOf(directory),
    };
  };
  const scope =
    workspaceDirectories.length === 0
      ? scopeOf(".")
      : {
          workspaces: Object.fromEntries(
            [".", ...workspaceDirectories].map((directory) => [directory, scopeOf(directory)]),
          ),
        };
  return {
    ...scope,
    ignoreExportsUsedInFile: isProductionRun(),
    ignore: [...STANDARD_COPIES, ...GENERATED, ...ignore],
    ignoreDependencies: [
      ...GENERATOR_DEPENDENCIES,
      ...(isProductionRun() ? [] : TEST_DEPENDENCIES),
      ...ignoreDependencies,
    ],
  };
}
