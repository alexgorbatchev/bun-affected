import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CONFIG_FILE_NAMES,
  CONFIG_FILE_REASON,
  DEFAULT_EVERYTHING,
  DEFAULT_MAP_ANCESTORS,
  DEFAULT_MAP_DIR,
  DEFAULT_MAP_KEEP,
  DEFAULT_MAP_TIMEOUT_MS,
  DEFAULT_RUN_TWICE_SECONDS,
  DEFAULT_TEST_GLOBS,
  PACKAGE_JSON_KEY,
} from "./constants";
import { isRecord } from "./isRecord";
import { parseConfig } from "./parseConfig";
import type { IAffectedConfig, IEverythingRule, IResolvedConfig } from "./types";

/** Types a configuration file's default export. */
export function defineConfig(config: IAffectedConfig): IAffectedConfig {
  return config;
}

interface ILoadedConfig {
  config: IAffectedConfig;
  configPath?: string;
}

async function readConfigFile(path: string): Promise<IAffectedConfig> {
  const loaded: unknown = await import(pathToFileURL(path).href);
  if (!isRecord(loaded) || !("default" in loaded)) {
    throw new Error(`${path}: the configuration file must export its configuration as the default export`);
  }
  return parseConfig(loaded["default"], path);
}

async function readPackageConfig(path: string): Promise<IAffectedConfig | undefined> {
  const manifest: unknown = await Bun.file(path).json();
  if (!isRecord(manifest) || manifest[PACKAGE_JSON_KEY] === undefined) {
    return undefined;
  }
  return parseConfig(manifest[PACKAGE_JSON_KEY], `${path} (${PACKAGE_JSON_KEY})`);
}

async function findConfig(root: string): Promise<ILoadedConfig> {
  const found = CONFIG_FILE_NAMES.map((name) => join(root, name)).filter((path) => existsSync(path));
  const [configPath] = found;
  if (configPath) {
    return { config: await readConfigFile(configPath), configPath };
  }
  const packagePath = join(root, "package.json");
  const fromPackage = existsSync(packagePath) ? await readPackageConfig(packagePath) : undefined;
  return { config: fromPackage ?? {} };
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

/** Fills the defaults of a configuration read from a file. */
export function resolveConfig(root: string, config: IAffectedConfig, configPath?: string): IResolvedConfig {
  const absoluteRoot = resolve(root);
  const configRule: IEverythingRule[] = configPath
    ? [{ match: toPosix(relative(absoluteRoot, configPath)), reason: CONFIG_FILE_REASON }]
    : [];
  const tests = config.tests === undefined ? DEFAULT_TEST_GLOBS : [config.tests].flat();
  const mapDir = config.mapDir ?? DEFAULT_MAP_DIR;
  return {
    root: absoluteRoot,
    configPath,
    tests,
    sourceRoots: config.sourceRoots ?? ["."],
    everything: [...(config.everything ?? DEFAULT_EVERYTHING), ...configRule],
    mapDir: isAbsolute(mapDir) ? mapDir : join(absoluteRoot, mapDir),
    base: config.base,
    runner: config.runner,
    map: {
      keep: config.map?.keep ?? DEFAULT_MAP_KEEP,
      ancestors: config.map?.ancestors ?? DEFAULT_MAP_ANCESTORS,
      runTwiceSeconds: config.map?.runTwiceSeconds ?? DEFAULT_RUN_TWICE_SECONDS,
      timeoutMs: config.map?.timeoutMs ?? DEFAULT_MAP_TIMEOUT_MS,
    },
  };
}

/**
 * Reads the configuration of the project at `root`: `bun-affected.config.ts`, or the `bun-affected` key of
 * package.json when there is no such file. `overrides` replace what the file sets, key by key.
 */
export async function loadConfig(
  root: string,
  overrides: IAffectedConfig = {},
  file?: string,
): Promise<IResolvedConfig> {
  const explicitPath = file === undefined ? undefined : resolve(root, file);
  const { config, configPath } =
    explicitPath === undefined
      ? await findConfig(resolve(root))
      : { config: await readConfigFile(explicitPath), configPath: explicitPath };
  const suiteMapDir =
    explicitPath === undefined
      ? undefined
      : join(DEFAULT_MAP_DIR, Bun.hash(toPosix(relative(resolve(root), explicitPath))).toString(16));
  const merged: IAffectedConfig = {
    tests: overrides.tests ?? config.tests,
    sourceRoots: overrides.sourceRoots ?? config.sourceRoots,
    everything: overrides.everything ?? config.everything,
    mapDir: overrides.mapDir ?? config.mapDir ?? suiteMapDir,
    base: overrides.base ?? config.base,
    runner: overrides.runner ?? config.runner,
    map: {
      keep: overrides.map?.keep ?? config.map?.keep,
      ancestors: overrides.map?.ancestors ?? config.map?.ancestors,
      runTwiceSeconds: overrides.map?.runTwiceSeconds ?? config.map?.runTwiceSeconds,
      timeoutMs: overrides.map?.timeoutMs ?? config.map?.timeoutMs,
    },
  };
  return resolveConfig(root, merged, configPath);
}
