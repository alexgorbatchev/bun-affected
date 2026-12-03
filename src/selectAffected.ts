import { existsSync } from "node:fs";
import { join } from "node:path";
import { changedPaths } from "./changedPaths";
import { createGitRunner, gitSync } from "./git";
import { createLineReader } from "./createLineReader";
import { createModuleGraph } from "./createModuleGraph";
import { createSourceReader, type ISourceReader } from "./createSourceReader";
import { findTestFiles } from "./findTestFiles";
import { loadConfig } from "./loadConfig";
import { findBase, resolveBase } from "./resolveBase";
import { selectByImports } from "./selectByImports";
import { selectByLines } from "./selectByLines";
import type { IAffectedResult, IFallback, IResolvedConfig, PathPredicate } from "./types";

export type SelectionMode = "hot" | "imports";

export interface ISelectAffectedOptions {
  root: string;
  /** The configuration to use. Defaults to the one {@link loadConfig} reads from the root. */
  config?: IResolvedConfig;
  /** The ref a change is compared with. Defaults to the configured base, then `origin/main`, then `origin/master`. */
  base?: string;
  /** `hot` judges by lines when a map exists and by imports otherwise; `imports` always follows imports. Default `hot`. */
  mode?: SelectionMode;
}

function tipOf(root: string, ref: string): string | null {
  return gitSync(root, ["rev-parse", `${ref}^{commit}`])?.trim() ?? null;
}

/** Whether `path` (relative to `root`) is in the working tree now. */
export function existsIn(root: string): PathPredicate {
  return (path) => existsSync(join(root, path));
}

/**
 * The test files a change affects, each with the reason it was chosen. In `imports` mode the change is every path that
 * differs from the merge base of the base ref and HEAD. In `hot` mode it is every path that differs from the commit of
 * the nearest map, which needs no base; without a map it is the same as in `imports` mode. Committed, uncommitted and
 * untracked paths all count.
 *
 * One TypeScript parser serves the whole selection: each source is parsed once, for the module graph and for judging
 * its changed lines alike, and the parser stops when the selection is done.
 */
export async function selectAffected(options: ISelectAffectedOptions): Promise<IAffectedResult> {
  const config = options.config ?? (await loadConfig(options.root));
  const sources = createSourceReader();
  try {
    return await selectWith(options, config, sources);
  } finally {
    await sources.close();
  }
}

async function selectWith(
  options: ISelectAffectedOptions,
  config: IResolvedConfig,
  sources: ISourceReader,
): Promise<IAffectedResult> {
  const root = config.root;
  const mode = options.mode ?? "hot";
  const git = createGitRunner(root);
  const tests = findTestFiles(root, config.tests);
  const graph = createModuleGraph(root, sources, config.sourceRoots);
  const exists = existsIn(root);

  if (mode === "imports") {
    const base = resolveBase(config, options.base);
    const found = await changedPaths(git, base);
    const selection = await selectByImports({
      changed: found.paths,
      tests,
      inputs: graph.inputs,
      exists,
      everything: config.everything,
      shouldRunAllOnChange: config.runner !== undefined,
    });
    return {
      mode,
      base,
      baseCommit: tipOf(root, base),
      comparedWith: found.commit,
      changed: found.paths,
      total: tests.length,
      files: selection.files,
      everything: selection.everything,
      deleted: selection.deleted,
      map: null,
      fallbacks: [],
    };
  }

  const foundBase = findBase(config, options.base);
  let fallbackCommit: string | undefined;
  const reader = createLineReader({
    root,
    mapDir: config.mapDir,
    ancestors: config.map.ancestors,
    inputs: graph.inputs,
    module: graph.module,
    fallback: async () => {
      const found = await changedPaths(git, resolveBase(config, options.base));
      fallbackCommit = found.commit;
      return found.paths;
    },
  });
  const changed = await reader.changed();
  const selection = await selectByLines({
    changed,
    tests,
    map: reader.map,
    hasExternalCoverage: config.runner !== undefined,
    everything: config.everything,
    inputs: graph.inputs,
    exists,
    compare: reader.compare,
    unseen: reader.unseen,
    resolve: reader.resolve,
    lists: reader.lists,
    parse: sources.parse,
  });
  const pathFallbacks: IFallback[] = selection.paths
    .filter(({ by }) => by === "graph")
    .map(({ path, why }) => ({ kind: "path", name: path, why }));
  const testFallbacks: IFallback[] = selection.blind.map(({ test, why }) => ({ kind: "test", name: test, why }));
  return {
    mode,
    base: foundBase ?? null,
    baseCommit: foundBase === undefined ? null : tipOf(root, foundBase),
    comparedWith: reader.map?.revision ?? fallbackCommit ?? "",
    changed,
    total: tests.length,
    files: selection.files,
    everything: selection.everything,
    deleted: changed.filter((path) => !exists(path)),
    map: selection.map ?? null,
    fallbacks: [...pathFallbacks, ...testFallbacks],
  };
}
