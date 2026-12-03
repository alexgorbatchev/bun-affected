import { isRecord, isStringList } from "./isRecord";
import type { IAffectedConfig, IEverythingRule, IMapSettings, ITestRunner, PathMatch } from "./types";

const CONFIG_KEYS = ["tests", "sourceRoots", "everything", "mapDir", "base", "map", "runner"];
const MAP_KEYS = ["keep", "ancestors", "runTwiceSeconds", "timeoutMs"];
const RUNNER_KEYS = ["run", "coverage"];
const RULE_KEYS = ["match", "reason", "scriptsByLines", "otherReason"];

function fail(source: string, message: string): never {
  throw new Error(`${source}: ${message}`);
}

function checkKeys(value: Record<string, unknown>, allowed: readonly string[], source: string, where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      fail(source, `unknown key "${key}" in ${where}; known keys: ${allowed.join(", ")}`);
    }
  }
}

function isPathMatch(value: unknown): value is PathMatch {
  const isOne = (item: unknown): boolean => typeof item === "string" || item instanceof RegExp;
  return isOne(value) || (Array.isArray(value) && value.length > 0 && value.every(isOne));
}

function parseRule(value: unknown, source: string, index: number): IEverythingRule {
  const where = `everything[${index}]`;
  if (!isRecord(value)) {
    return fail(source, `${where} must be an object with "match" and "reason"`);
  }
  checkKeys(value, RULE_KEYS, source, where);
  const { match, reason, scriptsByLines, otherReason } = value;
  if (!isPathMatch(match)) {
    return fail(source, `${where}.match must be a glob, a regular expression or a non-empty list of them`);
  }
  if (typeof reason !== "string" || reason === "") {
    return fail(source, `${where}.reason must be a non-empty string`);
  }
  if (scriptsByLines !== undefined && typeof scriptsByLines !== "boolean") {
    return fail(source, `${where}.scriptsByLines must be a boolean`);
  }
  if (otherReason !== undefined && typeof otherReason !== "string") {
    return fail(source, `${where}.otherReason must be a string`);
  }
  return { match, reason, scriptsByLines, otherReason };
}

function parseCount(value: unknown, source: string, name: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fail(source, `map.${name} must be a non-negative number`);
  }
  return value;
}

function parseMapSettings(value: unknown, source: string): IMapSettings | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    return fail(source, "map must be an object");
  }
  checkKeys(value, MAP_KEYS, source, "map");
  return {
    keep: parseCount(value["keep"], source, "keep"),
    ancestors: parseCount(value["ancestors"], source, "ancestors"),
    runTwiceSeconds: parseCount(value["runTwiceSeconds"], source, "runTwiceSeconds"),
    timeoutMs: parseCount(value["timeoutMs"], source, "timeoutMs"),
  };
}

function parseCommand(value: unknown, source: string, name: string): readonly string[] {
  if (!isStringList(value) || !value[0]) return fail(source, `runner.${name} must be a command and arguments`);
  return value;
}

function parseRunner(value: unknown, source: string): ITestRunner | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return fail(source, "runner must be an object");
  checkKeys(value, RUNNER_KEYS, source, "runner");
  return {
    run: parseCommand(value["run"], source, "run"),
    coverage: parseCommand(value["coverage"], source, "coverage"),
  };
}

/** Checks a configuration read from a file and returns it typed; `source` names the file in the errors. */
export function parseConfig(value: unknown, source: string): IAffectedConfig {
  if (!isRecord(value)) {
    return fail(source, "the configuration must be an object");
  }
  checkKeys(value, CONFIG_KEYS, source, "the configuration");
  const { tests, sourceRoots, everything, mapDir, base, map, runner } = value;
  if (tests !== undefined && typeof tests !== "string" && !isStringList(tests)) {
    return fail(source, "tests must be a glob or a list of globs");
  }
  if (sourceRoots !== undefined && !isStringList(sourceRoots)) {
    return fail(source, "sourceRoots must be a list of folders");
  }
  if (everything !== undefined && !Array.isArray(everything)) {
    return fail(source, "everything must be a list of rules");
  }
  if (mapDir !== undefined && typeof mapDir !== "string") {
    return fail(source, "mapDir must be a folder");
  }
  if (base !== undefined && typeof base !== "string") {
    return fail(source, "base must be a ref");
  }
  return {
    tests,
    sourceRoots,
    everything: everything?.map((rule, index) => parseRule(rule, source, index)),
    mapDir,
    base,
    map: parseMapSettings(map, source),
    runner: parseRunner(runner, source),
  };
}
