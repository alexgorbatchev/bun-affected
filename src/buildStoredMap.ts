import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { buildMap, type IBuildMapOptions, type IBuiltMap } from "./buildMap";
import { storeMap } from "./coverageMapStore";
import { findTestFiles } from "./findTestFiles";
import { gitSync } from "./git";
import { loadConfig } from "./loadConfig";
import type { IResolvedConfig } from "./types";

export interface IBuildStoredMapOptions extends Pick<
  IBuildMapOptions,
  "env" | "notes" | "outputDir" | "timings" | "signal" | "done"
> {
  root: string;
  config?: IResolvedConfig;
  /** The commit the map describes. Defaults to HEAD, which must then have no uncommitted change. */
  commit?: string;
  /** Test files that run at once. Defaults to the number of CPU cores. */
  jobs?: number;
}

export interface IStoredMap extends IBuiltMap {
  /** The file the map was kept in. */
  path: string;
  revision: string;
}

function requireGit(root: string, args: readonly string[], failure: string): string {
  const output = gitSync(root, args);
  if (output === undefined) {
    throw new Error(failure);
  }
  return output.trim();
}

/**
 * Builds the map of a commit and keeps it in the configured map directory. The tests run in the working tree when the
 * commit is HEAD, and in a temporary checkout of the commit otherwise; the checkout shares the working tree's installed
 * packages. A map records what the tests of a commit ran, so a working tree with uncommitted changes cannot give one.
 */
export async function buildStoredMap(options: IBuildStoredMapOptions): Promise<IStoredMap> {
  const config = options.config ?? (await loadConfig(options.root));
  const { root } = config;
  const head = requireGit(root, ["rev-parse", "HEAD"], `${root} is not a git checkout with a commit`);
  const revision =
    options.commit === undefined
      ? head
      : requireGit(
          root,
          ["rev-parse", "--verify", `${options.commit}^{commit}`],
          `git has no commit ${options.commit}`,
        );
  const isHead = revision === head;
  if (isHead && gitSync(root, ["status", "--porcelain"])?.trim()) {
    throw new Error(
      "a map records what the tests of a commit ran, and this checkout has uncommitted changes: commit or stash them first",
    );
  }
  const checkout = isHead ? undefined : mkdtempSync(join(tmpdir(), "bun-affected-checkout-"));
  try {
    if (checkout !== undefined) {
      requireGit(root, ["worktree", "add", "--detach", checkout, revision], `git could not check out ${revision}`);
      if (existsSync(join(root, "node_modules"))) {
        symlinkSync(join(root, "node_modules"), join(checkout, "node_modules"), "dir");
      }
    }
    const testRoot = checkout ?? root;
    const tests = findTestFiles(testRoot, config.tests);
    const built = await buildMap({
      root: testRoot,
      tests,
      coverageCommand: config.runner?.coverage,
      jobs: options.jobs ?? availableParallelism(),
      revision,
      timeoutMs: config.map.timeoutMs,
      runTwiceSeconds: config.map.runTwiceSeconds,
      env: options.env,
      notes: options.notes,
      outputDir: options.outputDir,
      timings: options.timings,
      signal: options.signal,
      done: options.done,
    });
    const path = storeMap(config.mapDir, built.map, config.map.keep);
    return { ...built, path, revision };
  } finally {
    if (checkout !== undefined) {
      gitSync(root, ["worktree", "remove", "--force", checkout]);
      rmSync(checkout, { recursive: true, force: true });
    }
  }
}
