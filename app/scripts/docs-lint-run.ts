// The docs lint half of the docs gate (app/scripts/check-docs.ts): the shared
// dev_process checks over this repository's markdown. Relative links and their
// #anchors resolve, repo paths and `npm run` scripts named in prose exist,
// headings are sentence case, and spelling is American
// (~/.claude/dev_process/standards/documentation.md#automated-checks).
//
// docs-lint.mjs beside this file is a verbatim copy of dev_process's
// lib/docs-lint.mjs; docs/PROCESS.md (Upgrades) says when to refresh it. CI
// has no dev_process checkout, so the copy is what runs. Update it by copying
// the file again, never by editing it here.
//
// Kept apart from check-docs.ts so the unit suite can run it against a
// fixture directory with the same configuration CI uses.

import { createDocsLint } from "./docs-lint.mjs";

// Top-level directories whose paths the docs name in prose, so a mention such
// as `app/lib/log.ts` is checked against the tree.
const PATH_ROOTS = ["app", "docs", "scripts", "deploy", "importer", "init-db", "caddy", ".github"];

// Words and phrases that keep their capitals in a sentence-case heading.
// Multi-word and dotted names go in NAMED_TERMS, since the noun check splits on
// spaces and drops punctuation.
const PROPER_NOUNS = [
  "Caddy",
  "Compose",
  "Docker",
  "Drizzle",
  "Finances_Test",
  "GlitchTip",
  "Metabase",
  "Playwright",
  "Postgres",
  "PostgreSQL",
  "Vitest",
];
const NAMED_TERMS = ["Finance Stack", "GitHub Releases", "Next.js", "Postgres's"];

// Paths the docs name that are deliberately absent from the repository. A
// file entry matches that path exactly; a directory entry, ending in "/",
// covers the files under it.
export const ABSENT_PATHS: readonly { path: string; why: string }[] = [
  { path: "app/.env.local", why: "you create it from app/.env.local.example; gitignored" },
  { path: "app/.env.production", why: "the file a build must never pick up (docs/secrets.md)" },
  { path: "importer/parsers/", why: "your own parsers; gitignored (docs/importer.md)" },
  { path: "caddy/Caddyfile.dist", why: "written beside caddy/Caddyfile by deploy.sh on an upgrade" },
  { path: ".github/labels.project.json", why: "a shared-process file this project doesn't use" },
  { path: ".github/release.json", why: "a shared-process file this project doesn't need" },
  { path: "init-db/01-create-databases.sh", why: "named as the script #225 replaced" },
];

const isAbsentPath = (path: string) =>
  ABSENT_PATHS.some((a) => (a.path.endsWith("/") ? path.startsWith(a.path) : path === a.path));

// CHANGELOG.md's released sections describe the tree as it was, and aren't
// edited after the release, so it's checked for links only.
const LINKS_ONLY = new Set(["CHANGELOG.md"]);

export interface DocsLintOptions {
  root: string;
  // Repo-relative markdown files to check.
  files: readonly string[];
  // app/package.json's scripts, for the `npm run` check.
  scripts: Record<string, string>;
}

export function lintDocs({ root, files, scripts }: DocsLintOptions): string[] {
  const lint = createDocsLint({
    root,
    pathRoots: PATH_ROOTS,
    properNouns: PROPER_NOUNS,
    namedTerms: NAMED_TERMS,
    scripts,
    skipPath: isAbsentPath,
  });
  for (const file of files) {
    const abs = `${root}/${file}`;
    if (LINKS_ONLY.has(file)) lint.checkMarkdown(abs, { mentions: false, style: false });
    else lint.checkMarkdown(abs);
  }
  return lint.problems;
}
