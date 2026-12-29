import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The check that keeps `make up` and `make down` off a stack started from another
// folder, and the Makefile that runs it (Issue #133). Both are copied into a
// throwaway checkout. docker, npm and node are stubs that record how they were called.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const LABEL = "com.docker.compose.project";
// Every container in the project, the stopped ones too, with its folder.
const PS = `docker ps -a --filter label=${LABEL}=finance-stack --format {{.Names}} {{.Label "${LABEL}.working_dir"}}\n`;

let tmp: string;
let repo: string;
let other: string;
let env: NodeJS.ProcessEnv;

function stub(name: string, body = "") {
  const path = join(tmp, "bin", name);
  const log = `echo "$(basename "$PWD")\\$ \${0##*/} $*" >>"${tmp}/calls"`;
  writeFileSync(path, `#!/bin/sh\n${log}\n${body}\n`);
  chmodSync(path, 0o755);
}

/** The stack's containers, as `docker ps` lists them: a name and a folder each. */
const containers = (...lines: string[]) =>
  stub("docker", `[ "$1" != ps ] || cat <<'EOF'\n${lines.join("\n")}\nEOF`);

/** What docker, npm and node were asked, without the folder unless `folders` is set. */
function calls(folders = false) {
  const log = existsSync(join(tmp, "calls")) ? readFileSync(join(tmp, "calls"), "utf8") : "";
  return folders ? log : log.replace(/^.*?\$ /gm, "");
}

function run(command: string, args: string[] = [], cwd = repo) {
  // PWD keeps a symlink in the path, as a shell's would.
  const options = { cwd, env: { ...env, PWD: cwd }, encoding: "utf8" } as const;
  const { status, stdout, stderr } = spawnSync(command, args, options);
  return { status, stdout, stderr };
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "compose-owner-")));
  [repo, other] = [join(tmp, "my checkout"), join(tmp, "installed stack")];
  for (const dir of [repo, other, join(repo, "app"), join(tmp, "bin")]) mkdirSync(dir);
  for (const file of ["Makefile", "scripts/check-compose-owner.sh"]) {
    if (existsSync(join(ROOT, file))) cpSync(join(ROOT, file), join(repo, file));
  }
  env = { ...process.env, PATH: `${tmp}/bin:${process.env.PATH}` };
  // Set when `make test` runs this suite, and they'd change what make does here.
  for (const key of ["MAKEFLAGS", "MFLAGS", "MAKELEVEL", "MAKEFILES"]) delete env[key];
  for (const name of ["npm", "node", "docker"]) stub(name);
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("check-compose-owner.sh", () => {
  const check = (cwd = repo) => run("scripts/check-compose-owner.sh", [], cwd);

  it("passes when the stack has no containers", () => {
    expect(check()).toEqual({ status: 0, stdout: "", stderr: "" });
    expect(calls()).toBe(PS);
  });

  it.each(["label", "checkout"])("passes this checkout's containers, with a symlink in the %s", (where) => {
    const link = join(tmp, "link");
    symlinkSync(repo, link);
    containers(`postgres ${where === "label" ? link : repo}`, `importer ${repo}`);
    expect(check(where === "label" ? repo : link)).toEqual({ status: 0, stdout: "", stderr: "" });
  });

  it("isn't misled by CDPATH", () => {
    mkdirSync(join(other, "scripts"));
    env.CDPATH = other;
    containers(`postgres ${repo}`);
    expect(run("sh", ["scripts/check-compose-owner.sh"]).status).toBe(0);
  });

  it.each([
    ["another folder", () => [`postgres ${other}`], () => other],
    ["another folder, listed last", () => [`postgres ${repo}`, `importer ${other}`], () => other],
    ["a folder that's gone", () => [`postgres ${tmp}/gone`], () => `${tmp}/gone`],
    // Docker Desktop, with Compose run from PowerShell. dash's echo reads \n as a line break.
    ["a Windows folder", () => ["postgres C:\\new stack"], () => "C:\\new stack"],
    // `cd ""` stays where it is, so a blank label would pass as this checkout's.
    ["a folder that wasn't recorded", () => ["postgres "], () => "an unknown folder"],
  ])("refuses containers from %s", (_name, lines, named) => {
    containers(...lines());
    const { status, stdout, stderr } = check();
    expect(status).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain(`was started from ${named()}, not from ${repo}.`);
    // Not "take it down first": this checkout would then start on that stack's data.
    expect(stderr).toContain('Run docker compose there, or see README.md, "Make targets".');
    expect(calls()).toBe(PS);
  });

  describe("with the Windows docker, run from WSL", () => {
    const WINDOWS = "\\\\wsl.localhost\\Ubuntu\\new\\my checkout";
    /** Has wslpath print this for the label's folder, and fail for any other. */
    const wslpath = (path: string, folder = WINDOWS) =>
      stub("wslpath", `[ "$1 $2" = '-u ${folder}' ] && printf '%s\\n' '${path}'`);

    it.each([WINDOWS, "C:\\new\\my checkout", "c:\\new\\my checkout"])("passes this checkout's containers, from %s", (folder) => {
      wslpath(repo, folder);
      containers(`postgres ${folder}`, `importer ${folder}`);
      expect(check()).toEqual({ status: 0, stdout: "", stderr: "" });
    });

    it.each([
      ["another folder", () => other],
      ["a folder that's gone", () => `${tmp}/gone`],
      // `cd` would stay in this checkout for both. The real one prints `C:` back for `C:`.
      ["a blank path", () => ""],
      ["a relative path", () => "."],
    ])("refuses when wslpath gives %s", (_name, path) => {
      wslpath(path());
      containers(`postgres ${WINDOWS}`);
      const { status, stderr } = check();
      expect(status).toBe(1);
      expect(stderr).toContain(`was started from ${WINDOWS}, not from ${repo}.`);
    });

    it("refuses when wslpath can't convert the folder", () => {
      wslpath(repo);
      containers(`postgres ${WINDOWS}`, "importer \\\\wsl.localhost\\Other\\stack");
      const { status, stderr } = check();
      expect(status).toBe(1);
      expect(stderr).toMatch(/^check-compose-owner: the importer container was started from /);
    });
  });

  it("refuses when docker can't list the containers", () => {
    stub("docker", "echo 'no daemon' >&2; exit 1");
    const { status, stderr } = check();
    expect(status).toBe(1);
    expect(stderr).toMatch(/^no daemon\n.*docker couldn't list/);
  });
});

// Skipped on a machine without make, but never in CI.
describe.skipIf(!process.env.CI && spawnSync("make", ["--version"]).error)("the Makefile", () => {
  const COMMANDS = {
    up: `${PS}docker compose up -d --build\n`,
    down: `${PS}docker compose down\n`,
    test: "npm test\n",
    lint: "npm run lint\n",
    "db-reset": "node scripts/reset-test-db.mjs\n",
    "logs-importer": "docker compose logs -f importer\n",
  };

  it.each([[[]], [["help"]]])("lists every target and starts nothing with `make %s`", (args) => {
    const { status, stdout } = run("make", args);
    expect(status).toBe(0);
    const listed = [...stdout.matchAll(/^ +make (\S+) +\S/gm)].map((match) => match[1]);
    expect(listed).toEqual(["help", ...Object.keys(COMMANDS)]);
    expect(calls()).toBe("");
  });

  it.each(Object.entries(COMMANDS))("runs the command for `make %s`", (target, commands) => {
    containers(`postgres ${repo}`);
    // A file with a target's name mustn't make it look up to date.
    writeFileSync(join(repo, target), "");
    expect(run("make", [target]).status).toBe(0);
    expect(calls()).toBe(commands);
    expect(calls(true)).toMatch(/^(npm|node)/.test(commands) ? /^app\$/ : /^my checkout\$/);
  });

  it.each(["up", "down"])("never reaches Compose when `make %s` is refused", (target) => {
    containers(`postgres ${other}`);
    const { status, stderr } = run("make", [target]);
    expect(status).not.toBe(0);
    expect(stderr).toContain(other);
    run("make", ["-i", target]);
    expect(calls()).toBe(PS + PS);
  });
});
