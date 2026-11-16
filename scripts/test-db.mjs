// Runs the tests that need a real Postgres (the files that read TEST_DATABASE_ADMIN_URL) against a
// throwaway Docker container, then removes it. Nothing here touches the dev database.
//
//   npm run test:db                      all database tests
//   npm run test:db -- order-lines-db    only files matching a name
//
// Needs Docker running. The container has its own random name and port and a password that exists
// only for this run.
import { spawnSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import net from "node:net";

const name = `tzs-test-pg-${randomBytes(3).toString("hex")}`;
const password = randomBytes(12).toString("hex");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

const docker = (...args) => spawnSync("docker", args, { encoding: "utf8" });

if (docker("version", "--format", "{{.Server.Version}}").status !== 0) {
  console.error("Docker is not running. Start Docker Desktop and try again.");
  process.exit(2);
}

const port = await freePort();
const started = docker(
  "run", "-d", "--rm", "--name", name,
  "-e", `POSTGRES_PASSWORD=${password}`,
  "-p", `127.0.0.1:${port}:5432`,
  "postgres:17",
);
if (started.status !== 0) {
  console.error(started.stderr || "could not start the test database container");
  process.exit(2);
}

const cleanup = () => {
  docker("stop", "-t", "1", name);
};
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));

// Wait until the server accepts connections (it restarts once during initialisation).
let ready = false;
for (let i = 0; i < 60 && !ready; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  ready = docker("exec", name, "pg_isready", "-U", "postgres", "-h", "127.0.0.1").status === 0
    && docker("exec", name, "psql", "-U", "postgres", "-h", "127.0.0.1", "-Atc", "select 1").status === 0;
}
if (!ready) {
  console.error("The test database did not become ready in time.");
  process.exit(2);
}

const filter = process.argv.slice(2);
const child = spawn(
  process.platform === "win32" ? "npx.cmd" : "npx",
  ["vitest", "run", ...(filter.length ? filter : ["db.test"])],
  {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      TEST_DATABASE_ADMIN_URL: `postgres://postgres:${password}@127.0.0.1:${port}/postgres`,
    },
  },
);
child.on("exit", (code) => process.exit(code ?? 1));
