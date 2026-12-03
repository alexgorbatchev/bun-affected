import { Glob } from "bun";

/**
 * The test files under `root` that match `patterns`, relative to it, with `/` and sorted. Files in `node_modules` and in
 * folders that start with a dot are left out.
 */
export function findTestFiles(root: string, patterns: readonly string[]): string[] {
  const found = new Set<string>();
  for (const pattern of patterns) {
    for (const path of new Glob(pattern).scanSync({ cwd: root, dot: false, onlyFiles: true })) {
      if (!path.split("/").includes("node_modules")) {
        found.add(path);
      }
    }
  }
  return [...found].sort();
}
