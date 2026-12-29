// `make db-reset` (Issue #133): drops Finances_Test, and rebuilds it with this
// checkout's migrations, grants and seeds. No other database is touched.
//
// The drop goes through `docker exec`, which asks for no password, but the migrations
// use DATABASE_URL. So everything that could make them fail, or run somewhere else, is
// checked before the drop. Messages never print the URL, which holds a password, or an
// error object, since Node's for a bad URL carries it.
//
// POSTGRES_CONTAINER names the container, for CI. The script is also in the migrate
// image, with the rest of this folder, but can't run there: that image has no docker.

import { spawnSync } from "node:child_process";
import { openSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The migrations run here, so a relative path in the URL means the same file to both.
process.chdir(app);

function refuse(message) {
  console.error(`db-reset: ${message}`);
  process.exit(1);
}

/** Runs a command, showing its errors, and returns its output, or null if it failed. */
function run(command, args, options = {}) {
  const stdio = ["ignore", "pipe", "inherit"];
  const { status, stdout } = spawnSync(command, args, { encoding: "utf8", stdio, ...options });
  return status === 0 ? (stdout ?? "") : null;
}

// import(), so that a missing package can be explained.
const [{ default: pg }, { config }] = await Promise.all([import("pg"), import("dotenv")]).catch((error) => {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  refuse("app/node_modules is missing. Run `npm install` in app/, then try again. Nothing was changed.");
});
config({ path: resolve(app, ".env.local"), quiet: true });
const container = process.env.POSTGRES_CONTAINER || "postgres";

const url = URL.parse(process.env.DATABASE_URL ?? "");
// The scheme too: with socket:, pg takes the database from ?db=, not the path.
if (!/^postgres(ql)?:$/.test(url?.protocol) || url.pathname !== "/Finances_Test") {
  refuse(
    "DATABASE_URL must be a postgresql:// URL that names Finances_Test, exactly. " +
      "Set it in app/.env.local, as app/.env.local.example shows. Nothing was changed."
  );
}

// Which server this is. The identifier alone isn't enough: a replica, or a server
// started from a copy of the data folder, has the same one.
const SERVER =
  "SELECT system_identifier || '/' || extract(epoch FROM pg_postmaster_start_time()) FROM pg_control_system()";

// The `postgres` database, because Finances_Test may be missing, and a session there
// would block the drop.
url.pathname = "/postgres";
let server;
try {
  // In the try, because pg reads the URL more strictly than URL.parse() and can throw.
  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 10_000 });
  await client.connect();
  const { rows } = await client.query(
    `SELECT rolname AS login, rolsuper AS superuser, (${SERVER}) AS id,
       ARRAY(SELECT rolname::text FROM pg_roles) AS roles
     FROM pg_roles WHERE rolname = current_user`
  );
  server = rows[0];
  await client.end();
} catch (error) {
  // With no server on localhost, the message is empty and only the code says so.
  refuse(`DATABASE_URL can't sign in: ${error.message || error.code}. Nothing was changed.`);
}
const { login, superuser, id, roles } = server;
if (!superuser) {
  refuse(`DATABASE_URL signs in as ${login}, which isn't a superuser, so it can't run the migrations. Nothing was changed.`);
}

const psql = ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", login, "-d"];
const query = (sql, ...options) =>
  run("docker", ["exec", container, ...psql, "postgres", ...options, "-c", sql]);
const file = (path, ...options) =>
  run("docker", ["exec", "-i", container, ...psql, "Finances_Test", ...options, "-f", "-"], {
    stdio: [openSync(resolve(app, "../init-db", path)), "ignore", "inherit"],
  });

// A tunnel can put another server on a local port.
const found = query(SERVER, "-At");
if (found === null) {
  refuse(`docker couldn't read the ${container} container. Start the stack, then try again. Nothing was changed.`);
}
if (found.trim() !== id) {
  refuse(`DATABASE_URL reaches another server than the ${container} container. Nothing was changed.`);
}
const grants = readFileSync(resolve(app, "../init-db/roles/02-grants.sql"), "utf8");
const missing = [...grants.matchAll(/\bTO (finance_\w+)/g)].find(([, role]) => !roles.includes(role));
if (missing) {
  refuse(`the server has no ${missing[1]} role, so the grants would fail. The migrate service creates it, once the stack runs this checkout's version. Nothing was changed.`);
}
if (run("npm", ["--version"]) === null) {
  refuse("npm can't be run, and the migrations need it. Nothing was changed.");
}

console.log(`Rebuilding Finances_Test in the ${container} container.`);
if (query('DROP DATABASE IF EXISTS "Finances_Test"') === null) {
  refuse(
    "Finances_Test couldn't be dropped, so nothing was changed. " +
      "If it's in use, stop what's using it, such as a dev server, then try again."
  );
}

const steps = {
  "creating it": () => query('CREATE DATABASE "Finances_Test"'),
  "the migrations": () => run("npm", ["run", "-s", "db:migrate"], { stdio: ["ignore", "inherit", "inherit"] }),
  "the grants": () => file("roles/02-grants.sql", "-v", `OWNER=${login}`),
  "the shared lookups": () => file("seeds/shared-lookups.sql"),
  "the mock data": () => file("seeds/finances-test-mock-data.sql"),
  "the balance history": () => file("seeds/rebuild-balance-history.sql"),
};
for (const [name, step] of Object.entries(steps)) {
  if (step() === null) {
    // drizzle-kit exits 1 without printing the SQL error, so only the server's log has it.
    const error = name === "the migrations" ? `in \`docker logs --since 5m ${container}\`` : "above";
    refuse(`${name} failed, so Finances_Test is only partly built. Fix the error ${error}, then run \`make db-reset\` again.`);
  }
}
// drizzle-kit ends without a line break.
console.log(
  "\nFinances_Test is rebuilt. Its users went too: to sign in to a dev server, " +
    "run `npm run auth:create-user -- <username>` in app/."
);
