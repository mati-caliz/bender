// Estándar de calidad: la base descartable de los tests `*.db.test.ts` (o `.db.spec.ts`). Lo copia
// quality/sync.sh y no se edita en el repo; run-tests.mjs lo usa con la opción `database` de
// test.config.mjs, sólo si hay alguno de esos tests en la corrida.
//
// Levanta un Postgres en un contenedor con tope de memoria en builds.slice (el servidor es el de
// producción), corre las migraciones de la app como dueño y les pasa la URL a los tests en
// TEST_DATABASE_URL. Si ya viene puesta usa esa base y no levanta nada.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";

const run = promisify(execFile);

const MEMORY_LIMIT = "512m";
const CONTROL_GROUP = "builds.slice";
const DATABASE_NAME = "app";
const OWNER = "postgres";
const READY_ATTEMPTS = 60;
const READY_PAUSE_MS = 1_000;
const PASSWORD_BYTES = 16;
const POSTGRES_PORT = "5432/tcp";

const docker = async (...dockerArguments) => {
  const { stdout } = await run("docker", dockerArguments);
  return stdout.trim();
};

const isReady = async (container) => {
  try {
    // Por 127.0.0.1: durante la inicialización el servidor sólo escucha por el socket.
    await docker("exec", container, "pg_isready", "-q", "-U", OWNER, "-d", DATABASE_NAME, "-h", "127.0.0.1");
    return true;
  } catch {
    return false;
  }
};

const waitUntilReady = async (container) => {
  for (let attempt = 0; attempt < READY_ATTEMPTS; attempt += 1) {
    if (await isReady(container)) {
      return;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, READY_PAUSE_MS);
    });
  }
  throw new Error(`la base de los tests no arrancó en ${READY_ATTEMPTS} s`);
};

const startContainer = async (image, initScript) => {
  const password = randomBytes(PASSWORD_BYTES).toString("hex");
  const initMount =
    initScript === undefined
      ? []
      : ["-v", `${path.resolve(initScript)}:/docker-entrypoint-initdb.d/init.sql:ro`];
  const container = await docker(
    ...["run", "-d", "--rm", "-m", MEMORY_LIMIT, `--cgroup-parent=${CONTROL_GROUP}`],
    ...["--tmpfs", "/var/lib/postgresql", "-p", "127.0.0.1::5432"],
    ...["-e", `POSTGRES_PASSWORD=${password}`, "-e", `POSTGRES_DB=${DATABASE_NAME}`],
    ...initMount,
    image,
  );
  const stop = () => docker("rm", "-f", container);
  try {
    await waitUntilReady(container);
    const address = (await docker("port", container, POSTGRES_PORT)).split("\n")[0];
    const port = address.split(":").pop();
    return { url: `postgres://${OWNER}:${password}@127.0.0.1:${port}/${DATABASE_NAME}`, stop };
  } catch (error) {
    await stop();
    throw error;
  }
};

/**
 * @param {{ image: string, migrate: string, initScript?: string }} settings
 * @returns {Promise<{ url: string, stop: () => Promise<unknown> }>}
 */
export const startTestDatabase = async ({ image, migrate, initScript }) => {
  const existing = process.env.TEST_DATABASE_URL;
  const database =
    existing === undefined
      ? await startContainer(image, initScript)
      : { url: existing, stop: () => Promise.resolve() };
  try {
    await run("sh", ["-c", migrate], { env: { ...process.env, DATABASE_URL: database.url } });
    return database;
  } catch (error) {
    await database.stop();
    throw error;
  }
};
