import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const RESET_SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../scripts/reset-test-db.mjs"
);

/**
 * Runs `make db-reset`'s script (Issue #133) with stubs for docker and npm, which
 * record how they were called, so no test can reach a real drop or migration.
 * `docker` and `npm` are what the stubs do after that, in sh.
 */
export function runReset(
  url: string | undefined,
  { docker = "exit 1", npm = "", script = RESET_SCRIPT } = {}
) {
  const bin = mkdtempSync(join(tmpdir(), "reset-test-db-"));
  const log = join(bin, "calls");
  try {
    for (const [name, body] of Object.entries({ docker, npm })) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "\${0##*/} $*" >>"${log}"\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    }
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    delete env.POSTGRES_CONTAINER;
    delete env.DATABASE_URL;
    if (url !== undefined) env.DATABASE_URL = url;
    const run = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
    return {
      status: run.status,
      output: run.stdout + run.stderr,
      calls: existsSync(log) ? readFileSync(log, "utf8") : "",
    };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}
