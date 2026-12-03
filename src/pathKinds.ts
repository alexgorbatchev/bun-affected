import { Glob } from "bun";
import type { PathMatch, PathPattern } from "./types";

const SCRIPT_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_FILE_PATTERN = /(?:\.(?:test|spec)|_(?:test|spec))\.(?:[cm]?[jt]s|[jt]sx)$/;

const globs = new Map<string, Glob>();

function globFor(pattern: string): Glob {
  const known = globs.get(pattern);
  if (known) {
    return known;
  }
  const created = new Glob(pattern);
  globs.set(pattern, created);
  return created;
}

function matchesOne(path: string, pattern: PathPattern): boolean {
  if (typeof pattern === "string") {
    return globFor(pattern).match(path);
  }
  pattern.lastIndex = 0;
  return pattern.test(path);
}

/** Whether the file is JavaScript or TypeScript, which Bun loads and covers. */
export function isScript(path: string): boolean {
  return SCRIPT_PATTERN.test(path);
}

/** Whether the file is named as a test file: `x.test.ts`, `x.spec.js`, `x_test.ts` and the like. */
export function isTestFile(path: string): boolean {
  return TEST_FILE_PATTERN.test(path);
}

/** Whether `path` (relative to the root, with `/`) matches one of the patterns and none that excludes. */
export function matchesPath(path: string, match: PathMatch): boolean {
  const patterns: readonly PathPattern[] = typeof match === "string" || match instanceof RegExp ? [match] : match;
  const excludes = patterns.filter((pattern) => typeof pattern === "string" && pattern.startsWith("!"));
  const includes = patterns.filter((pattern) => !excludes.includes(pattern));
  const isExcluded = excludes.some((pattern) => typeof pattern === "string" && matchesOne(path, pattern.slice(1)));
  return !isExcluded && includes.some((pattern) => matchesOne(path, pattern));
}
