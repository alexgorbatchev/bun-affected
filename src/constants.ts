import type { IEverythingRule, ITestInputs } from "./types";

/** Version of the map file format; a map of another version is not read. */
export const MAP_VERSION = 1;

export const CONFIG_FILE_NAMES: readonly string[] = [
  "bun-affected.config.ts",
  "bun-affected.config.mts",
  "bun-affected.config.js",
  "bun-affected.config.mjs",
];

export const PACKAGE_JSON_KEY = "bun-affected";

export const DEFAULT_MAP_DIR = ".cache/bun-affected";

/** Tried in order; the first that exists is the base. */
export const DEFAULT_BASE_REFS: readonly string[] = ["origin/main", "origin/master"];

const SCRIPT_EXTENSIONS = "{ts,tsx,js,jsx,mjs,cjs,mts,cts}";

export const DEFAULT_TEST_GLOBS: readonly string[] = [
  `**/*.{test,spec}.${SCRIPT_EXTENSIONS}`,
  `**/*_{test,spec}.${SCRIPT_EXTENSIONS}`,
];

export const DEFAULT_EVERYTHING: readonly IEverythingRule[] = [
  {
    match: ["package.json", "bun.lock", "bun.lockb", "bunfig.toml", "tsconfig*.json"],
    reason: "dependencies or compiler settings",
  },
];

export const DEFAULT_MAP_KEEP = 12;
export const DEFAULT_MAP_ANCESTORS = 400;
export const DEFAULT_RUN_TWICE_SECONDS = 20;
export const DEFAULT_MAP_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RUN_SECONDS = 1800;

/** The reason a configuration file selects everything. */
export const CONFIG_FILE_REASON = "the bun-affected configuration";

/** The graph of a test that loads nothing. */
export const EMPTY_TEST_INPUTS: ITestInputs = { modules: [], named: [], packages: [], env: [], open: [] };
