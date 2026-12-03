// CI gate (and `npm run check:docs`), in two halves:
//
//   1. The docs indexes (Issue #186): the two hand-maintained indexes agree
//      with the docs/ directory — every guide is linked from both, and neither
//      links a guide that no longer exists. The indexes are the "## Guides"
//      list in docs/README.md and the "## Documentation" list in the root
//      README.md. Both had drifted behind the directory, at different times and
//      by different guides, because nothing checked. See
//      app/scripts/docs-index-check.ts for why the check is scoped to the list
//      section rather than the whole file.
//   2. The docs lint: the shared dev_process checks over every markdown file —
//      links and anchors, repo paths and npm scripts named in prose, sentence-
//      case headings, and American spelling (app/scripts/docs-lint-run.ts).
//      The pre-release docs audit found these drifting with nothing to catch
//      them (PR #521).
//
// Mirrors the Seed-reference gate's ::error:: annotation + remediation-hint
// style.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  findDocsIndexProblems,
  type DocsIndex,
  type DocsIndexProblem,
} from "@/scripts/docs-index-check";
import { lintDocs } from "@/scripts/docs-lint-run";

// This file lives at app/scripts/, so ../../ is the repo root.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DOCS_DIR = join(REPO_ROOT, "docs");

// docs/README.md is the index, not a guide, so it is not expected to link
// itself.
const NOT_A_GUIDE = new Set(["README.md"]);

function readDocFilenames(): string[] {
  return readdirSync(DOCS_DIR)
    .filter((name) => name.endsWith(".md") && !NOT_A_GUIDE.has(name))
    .sort();
}

function readIndexes(): DocsIndex[] {
  return [
    {
      path: "docs/README.md",
      heading: "Guides",
      linkPrefix: "",
      markdown: readFileSync(join(DOCS_DIR, "README.md"), "utf8"),
    },
    {
      path: "README.md",
      heading: "Documentation",
      linkPrefix: "docs/",
      markdown: readFileSync(join(REPO_ROOT, "README.md"), "utf8"),
    },
  ];
}

function formatProblem(p: DocsIndexProblem): string {
  switch (p.reason) {
    case "unlisted":
      return (
        `::error::Docs index drift: docs/${p.doc} exists but is not linked from the ` +
        `"## ${p.heading}" list in ${p.index}`
      );
    case "dead-link":
      return (
        `::error::Docs index drift: the "## ${p.heading}" list in ${p.index} links ` +
        `docs/${p.doc}, which does not exist`
      );
    case "missing-section":
      return (
        `::error::Docs index gate: ${p.index} has no "## ${p.heading}" heading, so the ` +
        `gate cannot find the list it checks. Restore the heading or update the index ` +
        `definition in app/scripts/check-docs.ts.`
      );
  }
}

// Every markdown file git tracks or would track, so a new doc is checked
// before it's added. Files synced from dev_process are checked there, and
// can't be fixed here. `next dev` writes an untracked app/AGENTS.md.
function readMarkdownFiles(): string[] {
  const synced = Object.keys(
    JSON.parse(readFileSync(join(REPO_ROOT, ".dev-process.json"), "utf8")).files,
  );
  const skip = new Set([...synced, "app/AGENTS.md"]);
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", "*.md"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  )
    .split("\n")
    .filter((file) => file !== "" && !skip.has(file))
    .sort();
}

function checkIndexes(): boolean {
  const docs = readDocFilenames();
  const indexes = readIndexes();
  const problems = findDocsIndexProblems(docs, indexes);

  if (problems.length > 0) {
    for (const p of problems) console.error(formatProblem(p));
    console.error("");
    console.error(
      "every guide in docs/ is listed in two places — the \"## Guides\" list in " +
        "docs/README.md and the \"## Documentation\" list in README.md — and both must " +
        "name all of them (issue #186). Add or remove the entries above, following the " +
        "existing `- [Title](path) — description` format, then re-run `npm run check:docs`.",
    );
    return false;
  }

  console.log(
    `✓ Docs index gate: all ${docs.length} guides in docs/ are linked from ` +
      `${indexes.map((i) => i.path).join(" and ")}`,
  );
  return true;
}

function checkLint(): boolean {
  const files = readMarkdownFiles();
  const { scripts } = JSON.parse(readFileSync(join(REPO_ROOT, "app/package.json"), "utf8"));
  // The lint names files relative to the working directory.
  process.chdir(REPO_ROOT);
  const problems = lintDocs({ root: REPO_ROOT, files, scripts });

  if (problems.length > 0) {
    for (const p of problems) console.error(`::error::Docs lint: ${p}`);
    console.error("");
    console.error(
      "Fix each line above: a link or path that no longer resolves, a heading that " +
        "isn't sentence case, or a British spelling. A name that keeps its capitals " +
        "goes in PROPER_NOUNS or NAMED_TERMS, and a path that's absent on purpose in " +
        "ABSENT_PATHS, both in app/scripts/docs-lint-run.ts. Then re-run " +
        "`npm run check:docs`.",
    );
    return false;
  }

  console.log(`✓ Docs lint: ${files.length} markdown files pass`);
  return true;
}

function main(): void {
  // Both halves run, so one failure doesn't hide the other.
  const indexesOk = checkIndexes();
  const lintOk = checkLint();
  if (!indexesOk || !lintOk) process.exit(1);
}

main();
