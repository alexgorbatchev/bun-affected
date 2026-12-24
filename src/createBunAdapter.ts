import { isAbsolute, join, relative, resolve } from "node:path";
import { runtimeDigest } from "./adapterProcess";
import { DEFAULT_TEST_GLOBS } from "./constants";
import { createModuleGraph } from "./createModuleGraph";
import { createSourceReader } from "./createSourceReader";
import { findTestFiles } from "./findTestFiles";
import { isRecord, isStringList } from "./isRecord";
import { runBunBatch } from "./runBunBatch";
import type { IDiscoveredTest, IRunnerOptions, ITestAdapter } from "./testAdapter";

const SHARED_INPUTS = [
  "package.json",
  "bun.lock",
  "bun.lockb",
  "bunfig.toml",
  "tsconfig.json",
  "jsconfig.json",
  ".env",
  ".env.test",
  ".env.local",
  ".env.test.local",
];

export interface IBunAdapterOptions extends IRunnerOptions {
  root: string;
  isolate?: boolean;
  /** Bun configuration file inside the project, used in place of the root `bunfig.toml`. */
  config?: string;
  tests?: readonly string[];
  testBoundaries?: (file: string) => readonly string[] | undefined;
  /** Additional setup, configuration, or generated files, including Git-ignored inputs. */
  sharedFiles?: readonly string[];
  /** Repository-relative Git-visible inputs for tests with dynamic dependencies. */
  boundaries?: readonly string[];
}

interface IBunTestConfig {
  root: string;
  preload: string[];
  pathIgnorePatterns: string[];
}

function stringList(value: unknown): string[] {
  return typeof value === "string" ? [value] : isStringList(value) ? value : [];
}

async function readTestConfig(path: string): Promise<IBunTestConfig> {
  const config = Bun.file(path);
  const parsed: unknown = (await config.exists()) ? Bun.TOML.parse(await config.text()) : {};
  const settings = isRecord(parsed) && isRecord(parsed["test"]) ? parsed["test"] : {};
  return {
    root: typeof settings["root"] === "string" ? settings["root"] : ".",
    preload: [...(isRecord(parsed) ? stringList(parsed["preload"]) : []), ...stringList(settings["preload"])],
    pathIgnorePatterns: stringList(settings["pathIgnorePatterns"]),
  };
}

function isInside(root: string, path: string): boolean {
  const local = relative(root, path);
  return !isAbsolute(local) && local !== ".." && !local.startsWith("../");
}

function resolvePreload(root: string, name: string): string | undefined {
  try {
    const path = Bun.resolveSync(name, root);
    return isAbsolute(path) && isInside(root, path) && !path.split("/").includes("node_modules")
      ? relative(root, path)
      : undefined;
  } catch {
    return undefined;
  }
}

async function discoverBunTests(options: IBunAdapterOptions): Promise<IDiscoveredTest[]> {
  const root = resolve(options.root);
  if (options.config && !(await Bun.file(resolve(root, options.config)).exists())) {
    throw new Error(`Bun configuration file not found: ${options.config}`);
  }
  const config = await readTestConfig(resolve(root, options.config ?? "bunfig.toml"));
  const testRoot = resolve(root, config.root);
  if (!isInside(root, testRoot)) {
    throw new Error("Bun test.root must be inside the project.");
  }
  const ignored = config.pathIgnorePatterns.map((pattern) => new Bun.Glob(pattern));
  const files = findTestFiles(testRoot, options.tests ?? DEFAULT_TEST_GLOBS)
    .map((path) => relative(root, join(testRoot, path)))
    .filter((path) => !ignored.some((glob) => glob.match(path)));
  const reader = createSourceReader();
  try {
    const graph = createModuleGraph(root, reader);
    const preloads = config.preload.map((preload) => resolvePreload(root, preload));
    const setup = await Promise.all(preloads.flatMap((preload) => (preload ? [graph.inputs(preload)] : [])));
    const setupFiles = setup.flatMap(({ modules, named }) => [...modules, ...named]);
    const hasUnresolvedSetup = preloads.some((preload) => preload === undefined);
    const hasOpenSetup = setup.some(({ open }) => open.length > 0);
    return await Promise.all(
      files.map(async (id) => {
        const inputs = await graph.inputs(id);
        const boundaries = options.testBoundaries?.(id) ?? options.boundaries;
        return {
          id,
          file: id,
          files: [...inputs.modules, ...inputs.named, ...setupFiles],
          boundaries,
          runtimeKey: JSON.stringify(
            [...new Set([...inputs.packages, ...setup.flatMap(({ packages }) => packages)])].sort(),
          ),
          hasUnresolvedInputs: hasUnresolvedSetup || ((hasOpenSetup || inputs.open.length > 0) && !boundaries?.length),
        };
      }),
    );
  } finally {
    await reader.close();
  }
}

export function createBunAdapter(options: IBunAdapterOptions): ITestAdapter {
  const root = resolve(options.root);
  return {
    key: "bun/1",
    get runtimeKey() {
      return JSON.stringify([
        Bun.revision,
        process.platform,
        process.arch,
        runtimeDigest(options.runtimeEnv),
        options.runtimeIdentity,
        options.isolate,
        ...(options.config ? [options.config] : []),
      ]);
    },
    sharedFiles: [...SHARED_INPUTS, ...(options.config ? [options.config] : []), ...(options.sharedFiles ?? [])],
    discover: () => discoverBunTests(options),
    run: (ids, signal) =>
      runBunBatch({
        root,
        ids,
        signal,
        runner: options,
        args: [
          ...(options.config ? [`--config=${resolve(root, options.config)}`] : []),
          ...(options.isolate === false ? [] : ["--isolate"]),
          "--only-failures",
        ],
      }),
  };
}
