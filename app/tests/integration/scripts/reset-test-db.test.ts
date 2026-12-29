import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { runReset } from "../../support/run-reset";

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

/** A docker that answers with this server's identifier, or another one's. */
const container = (identifier: string) =>
  `case "$*" in *system_identifier*) echo ${identifier} ;; esac`;

let identifier: string;
let superuser: string;

beforeAll(async () => {
  await db.execute(sql.raw(`DROP ROLE IF EXISTS ${LOGIN}`));
  await db.execute(sql.raw(`CREATE ROLE ${LOGIN} LOGIN PASSWORD '${PASSWORD}'`));
  const { rows } = await db.execute<{ id: string; login: string }>(
    sql`SELECT system_identifier::text AS id, current_user AS login FROM pg_control_system()`
  );
  [identifier, superuser] = [rows[0].id, rows[0].login];
});

afterAll(async () => {
  await db.execute(sql.raw(`DROP ROLE IF EXISTS ${LOGIN}`));
});

describe("reset-test-db.mjs", () => {
  it.each([
    ["a wrong password", () => urlFor(superuser, "wrong-pw"), /can't sign in: password authentication failed/],
    ["a login that isn't a superuser", () => urlFor(LOGIN, PASSWORD), /signs in as reset_test_login, which isn't a superuser/],
  ])("refuses %s before it asks docker anything", (_name, url, message) => {
    const { status, output, calls } = runReset(url(), { docker: container(identifier) });
    expect(status).toBe(1);
    expect(output).toMatch(message);
    expect(output).not.toMatch(/wrong-pw|reset-test-pw/);
    expect(calls).toBe("");
  });

  it.each([
    ["the container is another server", () => container("1"), /DATABASE_URL reaches another server than the postgres container/],
    ["docker fails", () => "echo 'no such container' >&2; exit 1", /no such container\ndb-reset: docker couldn't read the postgres container/],
  ])("refuses when %s, and never drops", (_name, docker, message) => {
    const { status, output, calls } = runReset(process.env.DATABASE_URL, { docker: docker() });
    expect(status).toBe(1);
    expect(output).toMatch(message);
    expect(calls).toMatch(/^docker exec postgres psql .*system_identifier.*\n$/);
  });

  it("stops when the drop is refused", () => {
    const docker = `${container(identifier)}\ncase "$*" in *DROP*) exit 1 ;; esac`;
    const { status, output, calls } = runReset(process.env.DATABASE_URL, { docker });
    expect(status).toBe(1);
    expect(output).toContain("couldn't be dropped, so nothing was changed");
    expect(calls).not.toMatch(/CREATE|^npm/m);
  });

  it("rebuilds only Finances_Test, in order", () => {
    const { status, calls } = runReset(process.env.DATABASE_URL, { docker: container(identifier) });
    expect(status).toBe(0);
    const psql = `psql -X -q -v ON_ERROR_STOP=1 -U ${superuser}`;
    const file = `docker exec -i postgres ${psql} -d Finances_Test`;
    expect(calls.split("\n").slice(1)).toEqual([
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
      docker: container(identifier),
      npm: "exit 1",
    });
    expect(status).toBe(1);
    expect(output).toContain("Finances_Test is only partly built");
    // drizzle-kit doesn't print the SQL error.
    expect(output).toContain("Fix the error in `docker logs --tail 20 postgres`");
    expect(calls).toMatch(/npm run -s db:migrate\n$/);
  });
});
