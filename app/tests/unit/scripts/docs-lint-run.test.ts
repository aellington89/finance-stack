import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lintDocs } from "@/scripts/docs-lint-run";

// The docs lint with the configuration CI uses, against a fixture repository.
// The checks themselves are dev_process's and tested there; this pins what the
// configuration adds: the path roots, the absent paths, the names that keep
// their capitals, and CHANGELOG.md's links-only check.

const SCRIPTS = { "check:docs": "tsx scripts/check-docs.ts" };

let root: string;

function write(file: string, text: string) {
  const abs = join(root, file);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

function lint(files: string[]) {
  return lintDocs({ root, files, scripts: SCRIPTS });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "docs-lint-"));
  write("app/lib/log.ts", "");
  write("docs/guide.md", "# Guide\n\n## A section\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("lintDocs", () => {
  it("passes a doc whose links, paths, scripts and headings hold", () => {
    write(
      "README.md",
      [
        "# Finance Stack",
        "",
        "## Start Metabase with Docker on Next.js",
        "",
        "See [the guide](docs/guide.md#a-section), `app/lib/log.ts`, and `npm run check:docs`.",
        "",
      ].join("\n"),
    );
    expect(lint(["README.md"])).toEqual([]);
  });

  it("reports a broken link, a missing anchor, a missing path and an unknown script", () => {
    write(
      "README.md",
      [
        "# Title",
        "",
        "[Gone](docs/gone.md), [no anchor](docs/guide.md#nowhere), `app/lib/gone.ts`, `npm run nope`.",
        "",
      ].join("\n"),
    );
    const problems = lint(["README.md"]).join("\n");
    expect(problems).toContain("broken link: docs/gone.md");
    expect(problems).toContain("#nowhere");
    expect(problems).toContain("no such path: app/lib/gone.ts");
    expect(problems).toContain('no npm script "nope"');
  });

  it("reports a Title Case heading and a British spelling", () => {
    write("README.md", "# Title\n\n## Running Tests\n\nThe colour of it.\n");
    const problems = lint(["README.md"]).join("\n");
    expect(problems).toContain("heading isn't sentence case (\"Tests\")");
    expect(problems).toContain('"colour"');
  });

  it("skips the paths that are absent on purpose, and the files under them", () => {
    write(
      "README.md",
      "# Title\n\nCopy `app/.env.local`; parsers live in `importer/parsers/bank.py`.\n",
    );
    expect(lint(["README.md"])).toEqual([]);
  });

  it("still checks a path that only starts with an absent file's path", () => {
    write("README.md", "# Title\n\nCopy `app/.env.local.example` first.\n");
    const problems = lint(["README.md"]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("app/.env.local.example");
  });

  it("checks CHANGELOG.md for links only", () => {
    write(
      "CHANGELOG.md",
      "# Changelog\n\n## [1.0.0] - 2026-01-01\n\n- Removed `app/lib/old.ts` and its behaviour. See [Gone](docs/gone.md).\n",
    );
    const problems = lint(["CHANGELOG.md"]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("broken link: docs/gone.md");
  });
});
