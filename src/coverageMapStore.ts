import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { DEFAULT_MAP_KEEP, MAP_VERSION } from "./constants";
import { isRecord, isStringList } from "./isRecord";
import type { ICoverageMap } from "./types";

const SUFFIX = ".json.gz";

function isNumberList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === "number");
}

function isSourceHits(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["blob"] === "string" &&
    isNumberList(value["lines"]) &&
    Array.isArray(value["hits"]) &&
    value["hits"].every((hit) => Array.isArray(hit) && typeof hit[0] === "string" && isNumberList(hit[1]))
  );
}

function isCoverageMap(value: unknown): value is ICoverageMap {
  return (
    isRecord(value) &&
    value["version"] === MAP_VERSION &&
    typeof value["revision"] === "string" &&
    typeof value["builtAt"] === "string" &&
    isStringList(value["tests"]) &&
    isNumberList(value["seconds"]) &&
    isNumberList(value["unjudged"]) &&
    isRecord(value["sources"]) &&
    Object.values(value["sources"]).every(isSourceHits)
  );
}

function mapPath(dir: string, revision: string): string {
  return join(dir, `${revision}${SUFFIX}`);
}

/** The map kept for `revision`, or nothing when there is none this version can read. */
export function loadMap(dir: string, revision: string): ICoverageMap | undefined {
  try {
    const map: unknown = JSON.parse(gunzipSync(readFileSync(mapPath(dir, revision))).toString());
    return isCoverageMap(map) ? map : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Keeps `map` in `dir` under its commit, replacing the file in one step, and drops all but the newest `keep` maps by
 * when they were built. Returns the path of the file.
 */
export function storeMap(dir: string, map: ICoverageMap, keep: number = DEFAULT_MAP_KEEP): string {
  mkdirSync(dir, { recursive: true });
  const path = mapPath(dir, map.revision);
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, gzipSync(JSON.stringify(map)));
  renameSync(partial, path);
  const others = readdirSync(dir)
    .filter((name) => name.endsWith(SUFFIX))
    .map((name) => ({ name, built: loadMap(dir, name.slice(0, -SUFFIX.length))?.builtAt ?? "" }))
    .sort((a, b) => (a.built < b.built ? 1 : a.built > b.built ? -1 : 0));
  for (const { name } of others.slice(keep)) {
    rmSync(join(dir, name), { force: true });
  }
  return path;
}

/** The map of the first of `commits` (HEAD first, then its ancestors) that has one. */
export function findNearestMap(dir: string, commits: readonly string[]): ICoverageMap | undefined {
  const kept = new Set(existsSync(dir) ? readdirSync(dir) : []);
  for (const commit of commits) {
    const map = kept.has(`${commit}${SUFFIX}`) ? loadMap(dir, commit) : undefined;
    if (map) {
      return map;
    }
  }
  return undefined;
}
