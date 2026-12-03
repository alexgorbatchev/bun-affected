import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { findNearestMap } from "./coverageMapStore";
import { gitSync, outputLines } from "./git";
import { runsUnseen } from "./unseenCode";
import type { ICoverageMap, IFileComparison, IModuleFacts, ITestInputs } from "./types";

export interface ILineReaderOptions {
  root: string;
  /** Where the maps are kept. */
  mapDir: string;
  /** Commits before HEAD looked through for a map. */
  ancestors: number;
  inputs: (test: string) => Promise<ITestInputs>;
  /** What the script at a path says it does ({@link IModuleGraph.module}). */
  module: (path: string) => Promise<IModuleFacts | undefined>;
  /** The changed paths when there is no map: what differs from the merge base, as {@link changedPaths} finds them. */
  fallback: () => Promise<string[]> | string[];
}

export interface ILineReader {
  /** The map of the nearest commit before HEAD, or of HEAD, that has one. */
  map?: ICoverageMap;
  /** The paths that differ from the map's commit, committed or not, untracked files included. */
  changed: () => Promise<string[]>;
  compare: (path: string) => IFileComparison;
  unseen: (test: string) => Promise<string | undefined>;
  lists: (test: string) => Promise<boolean>;
  resolve: (from: string, specifier: string) => string | undefined;
}

/**
 * What a selection by lines reads from the project at `root`: the nearest map, the paths that differ from the map's
 * commit (from `fallback` when there is no map), each changed file then and now with its line differences, the module
 * through which a test can run code coverage does not see, whether a test lists a folder, and the file an import names.
 */
export function createLineReader(options: ILineReaderOptions): ILineReader {
  const { root } = options;
  const commits = outputLines(gitSync(root, ["rev-list", "-n", String(options.ancestors), "HEAD"]));
  const map = findNearestMap(options.mapDir, commits);
  const read = (path: string): string | undefined =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined;
  const unseenModules = new Map<string, Promise<boolean>>();
  const isUnseenModule = (path: string): Promise<boolean> => {
    const known = unseenModules.get(path);
    if (known) {
      return known;
    }
    const created = options.module(path).then((facts) => facts !== undefined && runsUnseen(path, facts));
    unseenModules.set(path, created);
    return created;
  };
  return {
    map,
    changed: async () => {
      if (!map) {
        return options.fallback();
      }
      const differ = outputLines(gitSync(root, ["diff", "--name-only", "--no-renames", map.revision]));
      const untracked = outputLines(gitSync(root, ["ls-files", "--others", "--exclude-standard"]));
      return [...new Set([...differ, ...untracked])].sort();
    },
    compare: (path) => ({
      old: map ? gitSync(root, ["show", `${map.revision}:${path}`]) : undefined,
      now: read(path),
      diff: (map && gitSync(root, ["diff", "-U0", "--no-renames", map.revision, "--", path])) ?? "",
    }),
    unseen: async (test) => {
      const { modules } = await options.inputs(test);
      const unseen = await Promise.all(modules.map(isUnseenModule));
      return modules.find((_, at) => unseen[at]);
    },
    lists: async (test) => (await options.module(test))?.listsFolders ?? false,
    resolve: (from, specifier) => {
      try {
        const found = Bun.resolveSync(specifier.replace(/\?.*$/s, ""), dirname(join(root, from)));
        const path = relative(root, found);
        return path.startsWith("..") || path.split(sep).includes("node_modules")
          ? undefined
          : path.split(sep).join("/");
      } catch {
        return undefined;
      }
    },
  };
}
