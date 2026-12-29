import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// Git for Windows checks files out with CRLF line endings by default, and Linux
// can't run a script whose first line ends in one. .gitattributes keeps LF in the
// files a shell or make reads (Issue #133).

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const SHELL = /^#!.*\b(ba|da)?sh\b/;

function git(...args: string[]) {
  const { status, stdout, stderr } = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  expect(status, stderr).toBe(0);
  return stdout.split("\0").slice(0, -1);
}

it("checks out every shell script and the Makefile with LF line endings", () => {
  // Mode 100…: a regular file, not a symlink.
  const tracked = git("ls-files", "-sz").filter((entry) => entry.startsWith("100"));
  const files = tracked
    .map((entry) => entry.slice(entry.indexOf("\t") + 1))
    .filter((file) => existsSync(join(ROOT, file))) // Deleted, but not staged yet.
    .filter((file) => file === "Makefile" || SHELL.test(readFileSync(join(ROOT, file), "latin1")));
  expect(files).toEqual(expect.arrayContaining(["Makefile", ".githooks/pre-commit", "scripts/check-compose-owner.sh"]));

  // Three fields for each file: its path, the attribute's name, and its value.
  const attributes = git("check-attr", "-z", "eol", "--", ...files);
  const others = files.filter((_file, i) => attributes[i * 3 + 2] !== "lf");
  expect(others).toEqual([]);
});
