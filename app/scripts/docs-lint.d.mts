// Types for docs-lint.mjs, the verbatim copy of dev_process's lib/docs-lint.mjs
// (see docs-lint-run.ts). Inferred from the JavaScript, skipPath's default
// `() => false` would refuse a callback that takes the path. Covers what
// docs-lint-run.ts and check-docs.ts use.

export interface DocsLintConfig {
  root: string;
  pathRoots?: string[];
  properNouns?: string[];
  namedTerms?: string[];
  scripts?: Record<string, string> | null;
  skipPath?: (path: string) => boolean;
  aliases?: [prefix: string, dir: string][];
}

export interface MarkdownCheckOptions {
  links?: boolean;
  mentions?: boolean;
  style?: boolean;
}

export interface DocsLint {
  problems: string[];
  checkMarkdown(abs: string, options?: MarkdownCheckOptions): void;
  finish(name: string, summary?: string): number;
}

export function createDocsLint(config: DocsLintConfig): DocsLint;

// The repo-relative paths .dev-process.json lists, or none without a manifest.
export function managedFiles(root: string): Set<string>;
