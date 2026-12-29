import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetCheckout, runReset } from "../../support/run-reset";

// What `make db-reset` refuses before it connects to anything (Issue #133). The
// refusals that need a server are in tests/integration/scripts/.

let root: string;
let script: string;

beforeEach(() => {
  ({ root, script } = resetCheckout());
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("reset-test-db.mjs", () => {
  it.each([
    ["another database", "postgresql://postgres:s3cret@localhost:1/Finances"],
    ["a name that only starts with Finances_Test", "postgresql://postgres:s3cret@localhost:1/Finances_Test2"],
    ["a name in other capitals", "postgresql://postgres:s3cret@localhost:1/finances_test"],
    // pg takes this one's database from ?db=.
    ["a socket", "socket:/Finances_Test?db=Finances&password=s3cret"],
    ["a URL that can't be read", "postgresql://postgres:s3cret@localhost:port/Finances_Test"],
    ["nothing", undefined],
  ])("refuses when DATABASE_URL names %s", (_name, url) => {
    const { status, output, calls } = runReset(url, { script });
    expect(status).toBe(1);
    expect(output).toMatch(/^db-reset: DATABASE_URL must be a postgresql:\/\/ URL that names Finances_Test/);
    expect(output).not.toContain("s3cret");
    expect(calls).toBe("");
  });

  it("reads DATABASE_URL from app/.env.local, and says when no server answers", () => {
    const url = "postgresql://postgres:s3cret@localhost:1/Finances_Test";
    writeFileSync(join(root, "app/.env.local"), `DATABASE_URL=${url}\n`);
    const { status, output, calls } = runReset(undefined, { script });
    expect(status).toBe(1);
    expect(output).toMatch(/^db-reset: DATABASE_URL can't sign in: .*ECONNREFUSED/);
    expect(output).not.toContain("s3cret");
    expect(calls).toBe("");
  });

  it("refuses when app/node_modules is missing", () => {
    rmSync(join(root, "app/node_modules"));
    const { status, output, calls } = runReset("postgresql://localhost:1/Finances_Test", { script });
    expect(status).toBe(1);
    expect(output).toMatch(/^db-reset: app\/node_modules is missing\. Run `npm install` in app\//);
    expect(calls).toBe("");
  });
});
