import { isAbsolute, resolve } from "node:path";
import { API } from "typescript/async";
import {
  isClassDeclaration,
  isEnumDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isMethodDeclaration,
  isPropertyDeclaration,
  isVariableDeclaration,
  type Node,
} from "typescript/ast";
import { changedPaths } from "./changedPaths";
import { findNearestMap, loadMap } from "./coverageMapStore";
import { createGitRunner, gitSync, outputLines } from "./git";
import { gitBlob } from "./gitBlob";
import { loadConfig } from "./loadConfig";
import { parseHunks } from "./parseHunks";
import { readCoverageMap } from "./readCoverageMap";
import { coveragePath, readLcovPoints } from "./readLcovPoints";
import type { IBlock } from "./types";

type QueryTarget = { file: string; symbol?: string } | { diff: string };

export interface ICoverageQueryOptions {
  root: string;
  target: QueryTarget;
  /** Use a standard LCOV report instead of a saved Bun map. */
  lcov?: string;
  /** For LCOV, the clean commit covered by the report. For a Bun map, the commit to load. */
  revision?: string;
}

interface ICoverageGap {
  line: number;
  name?: string;
}

interface ICoverageFile {
  path: string;
  state: "observed" | "unobserved" | "stale" | "unverified";
  lines: number[];
  branches: ICoverageGap[];
  functions: ICoverageGap[];
  tests: string[];
  available: ("line" | "branch" | "function")[];
}

export interface ICoverageQuery {
  version: 1;
  revision: string | null;
  files: ICoverageFile[];
  needsFreshCoverage: boolean;
}

async function symbolRanges(path: string, source: string, name: string): Promise<IBlock[]> {
  const api = new API();
  try {
    const { sourceFile } = await api.createSourceFile(path, source);
    const ranges: IBlock[] = [];
    const lineAt = (offset: number): number => sourceFile.getLineAndCharacterOfPosition(offset).line + 1;
    const visit = (node: Node): void => {
      if (
        (isFunctionDeclaration(node) ||
          isVariableDeclaration(node) ||
          isMethodDeclaration(node) ||
          isClassDeclaration(node) ||
          isPropertyDeclaration(node) ||
          isEnumDeclaration(node)) &&
        node.name &&
        isIdentifier(node.name) &&
        node.name.text === name
      ) {
        ranges.push({ first: lineAt(node.getStart(sourceFile)), last: lineAt(node.end - 1) });
      }
      node.forEachChild(visit);
    };
    visit(sourceFile);
    return ranges;
  } finally {
    await api.close();
  }
}

export async function queryCoverage(options: ICoverageQueryOptions): Promise<ICoverageQuery> {
  const root = resolve(options.root);
  const git = createGitRunner(root);
  const { target, lcov } = options;
  const revision = options.revision
    ? (await git(["rev-parse", "--verify", "--end-of-options", `${options.revision}^{commit}`])).trim()
    : undefined;
  const config = lcov ? undefined : await loadConfig(root);
  const map = config
    ? revision
      ? loadMap(config.mapDir, revision)
      : findNearestMap(
          config.mapDir,
          outputLines(await git(["rev-list", `--max-count=${config.map.ancestors + 1}`, "HEAD"])),
        )
    : undefined;
  const report = lcov ? Bun.file(isAbsolute(lcov) ? lcov : resolve(root, lcov)) : undefined;
  const points = report && (await report.exists()) ? readLcovPoints(await report.text(), root) : undefined;
  const reader = map && readCoverageMap(map);
  const diff = "diff" in target ? await changedPaths(git, target.diff) : undefined;
  const requested = "file" in target ? coveragePath(root, target.file) : undefined;
  if ("file" in target && !requested) {
    throw new Error("Expected a file inside the project.");
  }

  const files: ICoverageFile[] = [];
  for (const path of diff?.paths ?? (requested ? [requested] : [])) {
    const file = Bun.file(resolve(root, path));
    const source = (await file.exists()) ? await file.text() : undefined;
    const entry: ICoverageFile = {
      path,
      state: "unobserved",
      lines: [],
      branches: [],
      functions: [],
      tests: [],
      available: [],
    };
    files.push(entry);
    const observed = points?.get(path);
    const known = reader?.has(path) === true;
    if (!known && !observed?.length) {
      continue;
    }
    const blob = observed
      ? revision && gitSync(root, ["rev-parse", "--verify", `${revision}:${path}`])?.trim()
      : reader?.blob(path);
    if (!blob || source === undefined || blob !== gitBlob(source)) {
      entry.state = !blob && !revision ? "unverified" : "stale";
      continue;
    }
    let ranges: IBlock[] = [{ first: 1, last: Number.MAX_SAFE_INTEGER }];
    if (diff) {
      const patch = await git([
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--unified=0",
        diff.commit,
        "--",
        path,
      ]);
      ranges = parseHunks(patch)
        .filter(({ newCount }) => newCount > 0)
        .map(({ newStart, newCount }) => ({ first: newStart, last: newStart + newCount - 1 }));
      if (!patch && gitSync(root, ["cat-file", "-e", `${diff.commit}:${path}`]) === undefined) {
        ranges = [{ first: 1, last: Number.MAX_SAFE_INTEGER }];
      }
    } else if ("symbol" in target && target.symbol) {
      ranges = await symbolRanges(resolve(root, path), source, target.symbol);
    }
    const tests = new Set<string>();
    const available = new Set<ICoverageFile["available"][number]>();
    if (observed) {
      for (const { covered, kind, line, name, tests: attributed } of observed) {
        if (!ranges.some(({ first, last }) => line >= first && line <= last)) {
          continue;
        }
        entry.state = "observed";
        available.add(kind);
        for (const test of attributed) {
          tests.add(test);
        }
        if (!covered) {
          if (kind === "line") {
            entry.lines.push(line);
          } else {
            entry[kind === "branch" ? "branches" : "functions"].push({ line, name });
          }
        }
      }
    } else if (reader && map) {
      const executable = map.sources[path]?.lines ?? [];
      for (const { first, last } of ranges) {
        for (let index = 0; index < executable.length; index += 2) {
          for (
            let line = Math.max(first, executable[index] ?? 0);
            line <= Math.min(last, executable[index + 1] ?? 0);
            line++
          ) {
            entry.state = "observed";
            available.add("line");
            const attributed = reader.ran(path, line, line);
            if (!attributed.length) {
              entry.lines.push(line);
            }
            for (const test of attributed) {
              tests.add(test);
            }
          }
        }
      }
    }
    entry.lines = [...new Set(entry.lines)].sort((a, b) => a - b);
    entry.tests = [...tests].sort();
    entry.available = [...available].sort();
  }
  return {
    version: 1,
    revision: map?.revision ?? revision ?? null,
    files,
    needsFreshCoverage: files.some(({ state }) => state !== "observed"),
  };
}
