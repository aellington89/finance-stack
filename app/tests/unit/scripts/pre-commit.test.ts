import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The pre-commit hook (Issue #133), run by real `git commit`s in a throwaway
// repository. gitleaks, npm, npx and ESLint are stubs that record how they were
// called, so this pins what the hook asks of them, not what they find.

const HOOK = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../.githooks/pre-commit");
const TOOLS = ["git", "sh", "cat", "cp", "env", "find", "ln", "mktemp", "mv", "rm", "sed", "xargs"];
// How ESLint is called, up to the files. The second option is for a staged symlink
// whose target isn't staged: ESLint would refuse the commit over a missing file.
const ESLINT = "eslint\n--no-warn-ignored\n--no-error-on-unmatched-pattern\n--\n";

let tmp: string;
let repo: string;
let env: NodeJS.ProcessEnv;

function write(path: string, text: string) {
  const abs = resolve(repo, path);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

const read = (path: string) => readFileSync(resolve(repo, path), "utf8");

/** A stub that logs its name and arguments, one per line, and then runs `body`. */
function stub(path: string, body = "") {
  write(path, `#!/bin/sh\nprintf '%s\\n' "\${0##*/}" "$@" >>"${tmp}/calls"\n${body}\n`);
  chmodSync(resolve(repo, path), 0o755);
}

/** gitleaks's version, and what its scan does. */
const gitleaks = (body = "", version = "8.30.1") =>
  stub(`${tmp}/bin/gitleaks`, `[ "$1" != version ] || { echo "${version}"; exit 0; }\n${body}`);
const eslint = (body: string) => stub("app/node_modules/.bin/eslint", body);
const calls = () => (existsSync(join(tmp, "calls")) ? readFileSync(join(tmp, "calls"), "utf8") : "");
const called = (name: string) => calls().split("\n").includes(name);
const copies = () => readdirSync(join(repo, ".git")).filter((f) => /^pre-commit\.\w{6}$/.test(f));

function git(args: string[], cwd = repo) {
  const run = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout, output: run.stdout + run.stderr };
}

/** Commits, and says whether HEAD moved, which is what "refused" means here. */
function commit(args: string[] = [], cwd = repo) {
  const before = git(["rev-parse", "HEAD"]).stdout;
  const run = git(["commit", "-m", "change", ...args], cwd);
  return { ...run, refused: run.status !== 0 && git(["rev-parse", "HEAD"]).stdout === before };
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pre-commit-")));
  repo = join(tmp, "repo");
  mkdirSync(repo);
  // Nothing from the developer's git config, or from a hook running this suite.
  env = { ...process.env, PATH: `${tmp}/bin:${process.env.PATH}` };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  Object.assign(env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  for (const tool of ["npm", "npx"]) stub(`${tmp}/bin/${tool}`);
  gitleaks();
  eslint("");
  git(["init", "-q"]);
  for (const [key, value] of [["user.name", "t"], ["user.email", "t@example.com"]]) {
    git(["config", key, value]);
  }
  write(".gitignore", "node_modules\n");
  write("README.md", "readme\n");
  write("app/a.ts", "a1\na2\na3\na4\na5\n");
  write("app/b.ts", "b\n");
  git(["add", "."]);
  git(["commit", "-qm", "base"]);
  // Installed after the base commit, so only the commits under test run it.
  if (existsSync(HOOK)) cpSync(HOOK, join(repo, ".githooks/pre-commit"));
  git(["config", "core.hooksPath", ".githooks"]);
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("lint and types", () => {
  it.each(["directly", "through a symlink"])("refuses a lint error in a checkout reached %s", (how) => {
    const cwd = how === "directly" ? repo : join(tmp, "link");
    if (cwd !== repo) symlinkSync(repo, cwd);
    const file = "app/[id]/(group)/a b.ts";
    write(file, "x\n");
    git(["add", file]);
    eslint('for f; do :; done; echo "$(pwd -P)/$f"; exit 1');

    const run = commit([], cwd);

    expect(run.refused).toBe(true);
    expect(calls()).toContain(ESLINT + "[id]/(group)/a b.ts\n");
    expect(run.output).toMatch(/^app\/\[id\]\/\(group\)\/a b\.ts$/m);
    expect(run.output).not.toContain("pre-commit.");
    expect(calls()).toContain("npm\nrun\n-s\ntypecheck\n");
  });

  it.each([
    ["an edit", () => write("app/a.ts", "edited\n")],
    ["a deletion", () => rmSync(join(repo, "app/a.ts"))],
    ["a rename to .txt", () => git(["mv", "app/a.ts", "app/a.txt"])],
    ["a move out of app/", () => git(["mv", "app/a.ts", "a.ts"])],
  ])("refuses a type error caused by %s", (name, change) => {
    change();
    git(["add", "-A", "app"]);
    stub(`${tmp}/bin/npm`, `echo "b.ts(1,1): error TS2307 '$(pwd -P)/b.ts'"; exit 2`);

    const run = commit();

    expect(run.refused).toBe(true);
    expect(run.output).toContain("error TS2307 'app/b.ts'");
    // With no staged file left to lint, ESLint would lint the whole app.
    expect(called("eslint")).toBe(name === "an edit");
  });

  it.each(["ts", "tsx", "mts", "cts", "js", "mjs", "cjs", "jsx"])("checks a staged .%s file", (ext) => {
    write(`app/lib/new.${ext}`, "x\n");
    git(["add", "app"]);
    expect(commit().status).toBe(0);
    expect(calls()).toContain(`${ESLINT}lib/new.${ext}\n`);
    // JavaScript too: `allowJs` gives a .ts file the types of a .js file it imports.
    expect(called("npm")).toBe(true);
  });

  it("lints a file that's renamed and edited in one commit", () => {
    git(["mv", "app/a.ts", "app/c.ts"]);
    write("app/c.ts", "a1\na2\na3\na4\nedited\n");
    expect(commit(["-a"]).status).toBe(0);
    // Git has to see a rename, not a deletion and a new file.
    expect(git(["show", "--name-status", "--format=", "HEAD"]).stdout).toMatch(/^R\d+\tapp\/a\.ts\tapp\/c\.ts$/m);
    expect(calls()).toContain(ESLINT + "c.ts\n");
  });

  it("lints a symlink that becomes a file", () => {
    symlinkSync("a.ts", join(repo, "app/c.ts"));
    git(["add", "app/c.ts"]);
    git(["commit", "-qm", "link", "--no-verify"]);
    rmSync(join(repo, "app/c.ts"));
    write("app/c.ts", "x\n");
    expect(commit(["-a"]).status).toBe(0);
    expect(calls()).toContain(ESLINT + "c.ts\n");
  });

  it("runs when git takes its patterns literally", () => {
    write("app/a.ts", "edited\n");
    expect(git(["--literal-pathspecs", "commit", "-am", "x"]).status).toBe(0);
    expect(called("eslint") && called("npm")).toBe(true);
  });

  it("keeps the type checker's cache for the next commit", () => {
    stub(`${tmp}/bin/npm`, `cat tsconfig.tsbuildinfo >"${tmp}/cache"; echo cached >tsconfig.tsbuildinfo`);
    for (const [text, cache] of [["one\n", ""], ["two\n", "cached\n"]]) {
      write("app/a.ts", text);
      expect(commit(["-a"]).status).toBe(0);
      expect(read(`${tmp}/cache`)).toBe(cache);
    }
  });
});

describe("secrets", () => {
  it("refuses a secret before anything else runs", () => {
    write("app/a.ts", "edited\n");
    gitleaks('echo "color $(git config color.diff)"; git diff --staged; echo LEAK; exit 1');
    // A colored diff hides every secret from gitleaks, and without git's a/ and b/
    // it takes the first folder off the file's name.
    const settings = ["color.diff=always", "diff.noprefix=true", "diff.srcPrefix=", "diff.dstPrefix="];
    const withOption = git([...settings.flatMap((s) => ["-c", s]), "commit", "-am", "x"]);
    for (const s of settings) git(["config", ...s.split("=")]);

    const run = commit(["-a"]);

    expect(run.refused).toBe(true);
    expect(run.output).toContain("LEAK");
    expect(calls()).toContain("gitleaks\ngit\n--pre-commit\n--staged\n--redact\n--verbose\n");
    for (const { output } of [run, withOption]) {
      expect(output).toContain("color never\n");
      expect(output).toContain("\n--- a/app/a.ts\n+++ b/app/a.ts\n");
    }
    expect(called("eslint") || called("npm")).toBe(false);
  });

  it("keeps the other settings git was given for the commit", () => {
    // Such as a safe.directory that git needs to read the repository at all.
    Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "test.env", GIT_CONFIG_VALUE_0: "1" });
    gitleaks('echo "env $(git config test.env), option $(git config test.option)"');
    write("README.md", "edited\n");
    const run = git(["-c", "test.option=it's 2", "commit", "-am", "x"]);
    expect(run.status).toBe(0);
    expect(run.output).toContain("env 1, option it's 2\n");
  });

  it.each(["8.20.0", "9.0.0"])("runs with gitleaks %s", (version) => {
    gitleaks("", version);
    write("README.md", "edited\n");
    expect(commit(["-a"]).status).toBe(0);
    expect(calls()).toContain("gitleaks\ngit\n--pre-commit\n--staged\n");
  });

  it("refuses when git diff prints a warning, since gitleaks then finds nothing", () => {
    write("README.md", "edited\n");
    env.GIT_TRACE = "1";
    const run = commit(["-a"]);
    expect(run.refused).toBe(true);
    expect(run.output).toContain("gitleaks can't scan");
  });

  it("runs only the secret check when no code is staged in app/", () => {
    for (const file of ["root.ts", "app/style.css"]) {
      write(file, "x\n");
      git(["add", file]);
      expect(commit().status).toBe(0);
    }
    expect(called("gitleaks")).toBe(true);
    expect(called("eslint") || called("npm")).toBe(false);

    write("app/a.ts", "edited\n");
    expect(commit(["-a"]).status).toBe(0);
    expect(called("eslint") && called("npm")).toBe(true);
  });
});

describe("only what's staged", () => {
  // a.ts is staged in part, b.ts is edited but not staged, and new.ts is untracked.
  it.each([
    ["git commit", [], "staged\na2\na3\na4\na5\nb\n"],
    ["git commit -a", ["-a"], "staged\na2\na3\na4\nunstaged\nb-edit\n"],
    ["git commit <path>", ["app/b.ts"], "a1\na2\na3\na4\na5\nb-edit\n"],
  ])("checks what %s would commit", (_name, args, seen) => {
    write("app/a.ts", "staged\na2\na3\na4\na5\n");
    git(["add", "app/a.ts"]);
    write("app/a.ts", "staged\na2\na3\na4\nunstaged\n");
    write("app/b.ts", "b-edit\n");
    write("app/new.ts", "untracked\n");
    eslint(`cat a.ts b.ts >"${tmp}/seen"; ls >"${tmp}/files"`);

    expect(commit(args).status).toBe(0);

    expect(read(`${tmp}/seen`)).toBe(seen);
    expect(read(`${tmp}/files`)).not.toContain("new.ts");
  });
});

describe("a file marked with git add -N", () => {
  it("is left out of the check, as it is of the commit", () => {
    write("app/new.ts", "not staged\n");
    git(["add", "-N", "app/new.ts"]);
    write("app/a.ts", "edited\n");
    git(["add", "app/a.ts"]);
    eslint(`ls >"${tmp}/files"`);

    expect(commit().status).toBe(0);

    expect(read(`${tmp}/files`)).toBe("a.ts\nb.ts\nnode_modules\n");
    expect(git(["status", "--porcelain"]).output).toContain(" A app/new.ts\n");
  });
});

describe("the working tree", () => {
  beforeEach(() => {
    write("app/a.ts", "staged\n");
    git(["add", "app/a.ts"]);
    write("app/b.ts", "unstaged\n");
    write("note.txt", "untracked\n");
  });

  it.each([0, 1])("keeps what's saved during a check that exits %i", (code) => {
    const files = ["note.txt", "app/b.ts", "README.md"];
    eslint(`for f in ${files.join(" ")}; do echo saved >"${repo}/$f"; done; exit ${code}`);

    expect(commit().status).toBe(code);

    expect(files.map(read)).toEqual(["saved\n", "saved\n", "saved\n"]);
    expect(git(["stash", "list"]).output).toBe("");
    expect(copies()).toEqual([]);
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("is untouched when %s stops the check", async (signal) => {
    eslint(`touch "${tmp}/started"; sleep 30`);
    const before = git(["status", "--porcelain"]).output;
    // Its own process group, which is what a terminal or a tool's timeout signals.
    const child = spawn("git", ["commit", "-m", "x"], { cwd: repo, env, detached: true });
    const exited = new Promise((done) => child.on("exit", done));
    try {
      await vi.waitFor(() => expect(existsSync(join(tmp, "started"))).toBe(true), 5000);
      expect(copies()).toHaveLength(1);

      process.kill(-child.pid!, signal);
      await exited;

      await vi.waitFor(() => expect(copies()).toEqual([]), 5000);
      expect(git(["status", "--porcelain"]).output).toBe(before);
      expect(read("app/b.ts") + read("note.txt")).toBe("unstaged\nuntracked\n");
    } finally {
      if (child.exitCode === null && !child.signalCode) process.kill(-child.pid!, "SIGKILL");
    }
  }, 15_000);

  it("removes a killed run's copy once it's an hour old", () => {
    for (const [name, minutes] of [["oldold", 61], ["newnew", 59]] as const) {
      const dir = join(repo, ".git", `pre-commit.${name}`);
      mkdirSync(dir);
      utimesSync(dir, new Date(), new Date(Date.now() - minutes * 60_000));
    }
    expect(commit().status).toBe(0);
    expect(copies()).toEqual(["pre-commit.newnew"]);
  });
});

describe("missing tools", () => {
  const GITLEAKS = /gitleaks 8\.20\.0 or later.*CONTRIBUTING\.md/;
  type Case = [name: string, message: RegExp, remove: () => void];

  it.each<Case>([
    [
      "gitleaks is missing",
      GITLEAKS,
      () => {
        // A PATH of only what the hook uses, wherever gitleaks is installed.
        mkdirSync(join(tmp, "tools"));
        for (const tool of TOOLS) {
          const path = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout;
          symlinkSync(path.trim(), join(tmp, "tools", tool));
        }
        rmSync(join(tmp, "bin/gitleaks"));
        env.PATH = `${tmp}/bin:${tmp}/tools`;
      },
    ],
    // 8.18 has no `git` command, and 8.19 ignores --staged and passes a secret.
    ...["8.18.4", "8.19.3", "version is set by build process"].map(
      (version): Case => [`gitleaks says "${version}"`, GITLEAKS, () => gitleaks("", version)],
    ),
    [
      "app/node_modules is missing",
      /npm install.* in app\//,
      () => rmSync(join(repo, "app/node_modules"), { recursive: true }),
    ],
  ])("refuses the commit when %s", (_name, message, remove) => {
    remove();
    write("app/a.ts", "edited\n");

    const run = commit(["-a"]);

    expect(run.refused).toBe(true);
    expect(run.status).toBe(1);
    expect(run.output).toMatch(message);
    expect(called("npx") || called("npm") || called("eslint")).toBe(false);
  });
});
