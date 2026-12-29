import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { resetCheckout, runReset } from "../../support/run-reset";

// What `make db-reset` checks against a real server before it drops anything, and
// what it then runs (Issue #133). docker and npm are stubs, so Finances_Test is
// never touched: ci.yml's "Test database reset gate" runs the real thing.

const LOGIN = "reset_test_login";
const PASSWORD = "reset-test-pw";

/** DATABASE_URL with another login. */
function urlFor(user: string, password: string) {
  const url = new URL(process.env.DATABASE_URL!);
  Object.assign(url, { username: user, password });
  return url.href;
}

/** A docker whose container is this server, or another one. */
const container = (id = identifier, started = startTime) =>
  `case "$*" in *system_identifier*) echo ${id}/${started} ;; esac`;

let identifier: string;
let startTime: string;
let superuser: string;

beforeAll(async () => {
  await db.execute(sql.raw(`DROP ROLE IF EXISTS ${LOGIN}`));
  await db.execute(sql.raw(`CREATE ROLE ${LOGIN} LOGIN PASSWORD '${PASSWORD}'`));
  const { rows } = await db.execute<{ id: string; started: string; login: string }>(sql`
    SELECT system_identifier::text AS id, current_user AS login,
      extract(epoch FROM pg_postmaster_start_time())::text AS started
    FROM pg_control_system()
  `);
  [identifier, startTime, superuser] = [rows[0].id, rows[0].started, rows[0].login];
});

afterAll(async () => {
  await db.execute(sql.raw(`DROP ROLE IF EXISTS ${LOGIN}`));
});

describe("reset-test-db.mjs", () => {
  it.each([
    ["a wrong password", () => urlFor(superuser, "wrong-pw"), /can't sign in: password authentication failed/],
    ["a login that isn't a superuser", () => urlFor(LOGIN, PASSWORD), /signs in as reset_test_login, which isn't a superuser/],
  ])("refuses %s before it asks docker anything", (_name, url, message) => {
    const { status, output, calls } = runReset(url(), { docker: container() });
    expect(status).toBe(1);
    expect(output).toMatch(message);
    expect(output).not.toMatch(/wrong-pw|reset-test-pw/);
    expect(calls).toBe("");
  });

  it.each([
    ["the container is another server", () => container("1"), /DATABASE_URL reaches another server than the postgres container/],
    // A replica, or a server started from a copy of the data folder, has the same identifier.
    ["the container runs a copy of the server's data", () => container(identifier, "1"), /DATABASE_URL reaches another server/],
    ["docker fails", () => "echo 'no such container' >&2; exit 1", /no such container\ndb-reset: docker couldn't read the postgres container/],
  ])("refuses when %s, and never drops", (_name, docker, message) => {
    const { status, output, calls } = runReset(process.env.DATABASE_URL, { docker: docker() });
    expect(status).toBe(1);
    expect(output).toMatch(message);
    expect(calls).toMatch(/^docker exec postgres psql .*system_identifier.*\n$/);
  });

  it("refuses when npm can't run, which the migrations need", () => {
    const { status, output, calls } = runReset(process.env.DATABASE_URL, { docker: container(), npm: "exit 1" });
    expect(status).toBe(1);
    expect(output).toContain("npm can't be run");
    expect(calls).not.toContain("DROP");
  });

  it("refuses when a role the grants name doesn't exist", () => {
    const { root, script } = resetCheckout();
    try {
      mkdirSync(join(root, "init-db/roles"), { recursive: true });
      const grants = "GRANT SELECT ON a TO finance_app;\nGRANT SELECT ON a TO finance_nobody;\n";
      writeFileSync(join(root, "init-db/roles/02-grants.sql"), grants);
      const { status, output, calls } = runReset(process.env.DATABASE_URL, { docker: container(), script });
      expect(status).toBe(1);
      expect(output).toContain("the server has no finance_nobody role");
      expect(calls).not.toContain("DROP");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads POSTGRES_CONTAINER from app/.env.local too", () => {
    const { root, script } = resetCheckout();
    try {
      writeFileSync(join(root, "app/.env.local"), "POSTGRES_CONTAINER=my-postgres\n");
      const { output, calls } = runReset(process.env.DATABASE_URL, { script });
      expect(output).toContain("docker couldn't read the my-postgres container");
      expect(calls).toMatch(/^docker exec my-postgres /);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stops when the drop is refused", () => {
    const docker = `${container()}\ncase "$*" in *DROP*) exit 1 ;; esac`;
    const { status, output, calls } = runReset(process.env.DATABASE_URL, { docker });
    expect(status).toBe(1);
    expect(output).toContain("couldn't be dropped, so nothing was changed");
    expect(calls).not.toMatch(/CREATE|db:migrate/);
  });

  it("rebuilds only Finances_Test, in order", () => {
    const { status, output, calls } = runReset(process.env.DATABASE_URL, { docker: container() });
    expect(status).toBe(0);
    const psql = `psql -X -q -v ON_ERROR_STOP=1 -U ${superuser}`;
    const file = `docker exec -i postgres ${psql} -d Finances_Test`;
    // The users table goes too, and no seed brings a login back.
    expect(output).toContain("npm run auth:create-user -- <username>");
    expect(calls.split("\n").slice(-8)).toEqual([
      `docker exec postgres ${psql} -d postgres -c DROP DATABASE IF EXISTS "Finances_Test"`,
      `docker exec postgres ${psql} -d postgres -c CREATE DATABASE "Finances_Test"`,
      "npm run -s db:migrate",
      `${file} -v OWNER=${superuser} -f -`,
      ...Array(3).fill(`${file} -f -`),
      "",
    ]);
  });

  it("says the database is partly built when a later step fails", () => {
    const { status, output, calls } = runReset(process.env.DATABASE_URL, {
      docker: container(),
      npm: '[ "$1" = --version ]',
    });
    expect(status).toBe(1);
    expect(output).toContain("Finances_Test is only partly built");
    // drizzle-kit doesn't print the SQL error.
    expect(output).toContain("Fix the error in `docker logs --since 5m postgres`");
    expect(calls).toMatch(/npm run -s db:migrate\n$/);
  });
});
