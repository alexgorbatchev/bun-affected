import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { SaxesParser } from "saxes";
import { DEFAULT_TEST_GLOBS } from "./constants";
import { createModuleGraph } from "./createModuleGraph";
import { createSourceReader } from "./createSourceReader";
import { findTestFiles } from "./findTestFiles";
import { isRecord, isStringList } from "./isRecord";
import type { IAdapterRun, IDiscoveredTest, ITestAdapter, ITestResult } from "./testAdapter";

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

export interface IBunAdapterOptions {
  root: string;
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
  const config = await readTestConfig(join(root, "bunfig.toml"));
  const testRoot = resolve(root, config.root);
  if (!isInside(root, testRoot)) {
    throw new Error("Bun test.root must be inside the project.");
  }
  const ignored = config.pathIgnorePatterns.map((pattern) => new Bun.Glob(pattern));
  const files = findTestFiles(testRoot, DEFAULT_TEST_GLOBS)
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
        return {
          id,
          files: [...inputs.modules, ...inputs.named, ...setupFiles],
          boundaries: options.boundaries,
          runtimeKey: JSON.stringify(
            [...new Set([...inputs.packages, ...setup.flatMap(({ packages }) => packages)])].sort(),
          ),
          hasUnresolvedInputs:
            hasUnresolvedSetup || ((hasOpenSetup || inputs.open.length > 0) && !options.boundaries?.length),
        };
      }),
    );
  } finally {
    await reader.close();
  }
}

function readBunResults(xml: string, root: string): ITestResult[] {
  const results: ITestResult[] = [];
  const parser = new SaxesParser();
  let depth = 0;
  parser.on("opentag", ({ name, attributes }) => {
    depth++;
    if (depth !== 2 || name !== "testsuite") {
      return;
    }
    const file = attributes["file"];
    const id = file === undefined ? "" : relative(root, resolve(root, file));
    if (!id) {
      return;
    }
    const failed = Number(attributes["failures"]);
    const skipped = Number(attributes["skipped"]);
    const total = Number(attributes["tests"]);
    const outcome = failed > 0 ? "failed" : total > 0 && skipped === 0 && failed === 0 ? "passed" : "skipped";
    results.push({ id, outcome });
  });
  parser.on("closetag", () => {
    depth--;
  });
  parser.write(xml).close();
  return results;
}

async function runBunTests(root: string, ids: readonly string[]): Promise<IAdapterRun> {
  const directory = await mkdtemp(join(tmpdir(), "bun-affected-junit-"));
  const report = join(directory, "report.xml");
  try {
    const child = Bun.spawn(
      [
        process.execPath,
        "test",
        "--isolate",
        "--only-failures",
        "--reporter=junit",
        `--reporter-outfile=${report}`,
        ...ids.map((id) => `./${id}`),
      ],
      { cwd: root, stdin: "ignore", stdout: "inherit", stderr: "inherit" },
    );
    const code = await child.exited;
    const file = Bun.file(report);
    const results = (await file.exists()) ? readBunResults(await file.text(), root) : [];
    // A nonzero process result without an attributed failure cannot certify the report.
    const wasInterrupted =
      child.signalCode !== null || (code !== 0 && !results.some(({ outcome }) => outcome === "failed"));
    return { results, wasInterrupted };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function createBunAdapter(options: IBunAdapterOptions): ITestAdapter {
  const root = resolve(options.root);
  return {
    key: "bun/1",
    get runtimeKey() {
      const environment = Object.entries(process.env).sort(([left], [right]) => left.localeCompare(right));
      const digest = Bun.SHA256.hash(JSON.stringify(environment), "hex");
      return JSON.stringify([Bun.revision, process.platform, process.arch, digest]);
    },
    sharedFiles: [...SHARED_INPUTS, ...(options.sharedFiles ?? [])],
    discover: () => discoverBunTests(options),
    run: (ids) => runBunTests(root, ids),
  };
}
