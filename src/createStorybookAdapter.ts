import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/async";
import type { SourceFile } from "typescript/ast";
import { runAdapterProcess, runtimeDigest } from "./adapterProcess";
import { createModuleGraph } from "./createModuleGraph";
import { createSourceReader } from "./createSourceReader";
import { isRecord } from "./isRecord";
import { isScript } from "./pathKinds";
import { isQuietModule, sliceStorySource } from "./sliceStorySource";
import type { IDiscoveredTest, IAdapterRun, IRunnerOptions, ITestAdapter, ITestResult } from "./testAdapter";

const RUNNER = fileURLToPath(new URL("./storybookRunner.ts", import.meta.url));
const EXTENSIONS = ["ts", "mts", "cts", "js", "mjs", "cjs", "tsx", "jsx"];

export interface IStorybookAdapterOptions extends IRunnerOptions {
  root: string;
  /** URL of a running Storybook from the current checkout. */
  url: string | (() => Promise<string>);
  configDir?: string;
  timeout?: number;
  tags?: { include?: readonly string[]; exclude?: readonly string[]; skip?: readonly string[] };
  workers?: number;
  isolation?: "story" | "component";
  sharedFiles?: readonly string[];
  /** Git-visible inputs for custom builders, aliases and runtime-only dependencies. */
  boundaries?: readonly string[];
}

interface IIndexedStory {
  id: string;
  title: string;
  name: string;
  importPath?: string;
  exportName?: string;
  rawComponentPath?: string;
  tags: string[];
}

type StorybookReport<T> = { report: T } | { partial: ITestResult[] };

function localPath(root: string, path: string | undefined): string | undefined {
  if (!path || path.startsWith("virtual:")) return undefined;
  const local = relative(root, resolve(root, path));
  return local && local !== ".." && !local.startsWith("../") ? local : undefined;
}

async function runnerUrl(options: IStorybookAdapterOptions): Promise<string> {
  return typeof options.url === "string" ? options.url : options.url();
}

async function readCheckpoint(path: string): Promise<ITestResult[]> {
  const file = Bun.file(path);
  if (!(await file.exists())) return [];
  // A stop may land during an append. Only newline-terminated records were fully written.
  const rows = (await file.text()).split("\n").slice(0, -1);
  const passed: ITestResult[] = [];
  for (const row of rows) {
    const result: unknown = JSON.parse(row);
    if (!isRecord(result) || typeof result["id"] !== "string" || result["isInfrastructureFailure"]) return [];
    if (result["outcome"] !== "passed") continue;
    const durationMs = result["durationMs"];
    passed.push({
      id: result["id"],
      outcome: "passed",
      ...(typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0 ? { durationMs } : {}),
    });
  }
  return passed;
}

async function invoke<T>(
  runner: string,
  url: string,
  options: IStorybookAdapterOptions,
  ids?: readonly string[],
  signal?: AbortSignal,
): Promise<StorybookReport<T>> {
  const directory = await mkdtemp(join(tmpdir(), "bun-affected-storybook-"));
  try {
    const input = join(directory, "options.json");
    const output = join(directory, "report.json");
    const checkpoint = join(directory, "progress.jsonl");
    await Bun.write(
      input,
      JSON.stringify({
        url: url.endsWith("/") ? url : `${url}/`,
        configDir: options.configDir ?? ".storybook",
        timeout: options.timeout,
        tags: options.tags,
        workers: options.workers,
        isolation: options.isolation,
        ids,
      }),
    );
    const { exitCode, stdout, stderr, wasSignalled } = await runAdapterProcess(
      options,
      [process.execPath, RUNNER, runner, input, output, checkpoint],
      {
        phase: ids ? "run" : "discover",
        cwd: options.root,
        env: process.env,
        signal,
      },
    );
    if (exitCode !== 0) {
      if (ids && signal?.aborted) return { partial: wasSignalled ? await readCheckpoint(checkpoint) : [] };
      throw new Error(stderr.trim() || stdout.trim() || `Storybook runner exited with code ${exitCode}.`);
    }
    return { report: (await Bun.file(output).json()) as T };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function discoverInputs(
  options: IStorybookAdapterOptions,
  stories: readonly IIndexedStory[],
  configFiles: readonly string[],
  url: string,
): Promise<IDiscoveredTest[]> {
  const { root } = options;
  const reader = createSourceReader();
  const api = new API();
  try {
    const files = new Map<string, Promise<string>>();
    const read = (path: string) => {
      const cached = files.get(path) ?? Bun.file(join(root, path)).text();
      files.set(path, cached);
      return cached;
    };
    const graph = createModuleGraph(root, reader);
    const trees = new Map<string, Promise<SourceFile>>();
    const parse = (path: string) => {
      const cached =
        trees.get(path) ??
        read(path).then(async (text) => (await api.createSourceFile(join(root, path), text)).sourceFile);
      trees.set(path, cached);
      return cached;
    };
    const config = await Promise.all(configFiles.map((file) => graph.inputs(file)));
    const configOpen = config.some(({ open }) => open.length > 0);
    const configInputs = config.flatMap(({ modules, named }) => [...modules, ...named]);
    const configPackages = config.flatMap(({ packages }) => packages);
    const allExports = new Map<string, Set<string>>();
    for (const story of stories) {
      if (story.importPath && story.exportName) {
        const exports = allExports.get(story.importPath) ?? new Set<string>();
        exports.add(story.exportName);
        allExports.set(story.importPath, exports);
      }
    }
    const quiet = new Map<string, Promise<boolean>>();
    const quietModule = (path: string) => {
      const cached =
        quiet.get(path) ??
        (isScript(path) ? parse(path).then(isQuietModule, () => false) : Promise.resolve(extname(path) === ".json"));
      quiet.set(path, cached);
      return cached;
    };
    const canOmit = async (from: string, specifier: string) => {
      try {
        const resolved = Bun.resolveSync(specifier, dirname(join(root, from)));
        const path = localPath(root, resolved);
        if (!path || path.split("/").includes("node_modules")) return false;
        const graphInputs = await graph.inputs(path);
        return !graphInputs.open.length && (await Promise.all(graphInputs.modules.map(quietModule))).every(Boolean);
      } catch {
        return false;
      }
    };
    const host = new URL(url).hostname;
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(host);
    return await Promise.all(
      stories.map(async (story) => {
        const candidate = localPath(root, story.importPath);
        const path = candidate && (await Bun.file(join(root, candidate)).exists()) ? candidate : undefined;
        const component = localPath(root, story.rawComponentPath);
        const exports = story.importPath && allExports.get(story.importPath);
        const slice =
          path && isScript(path) && story.exportName && exports && exports.size > 1
            ? sliceStorySource(await parse(path), await read(path), story.exportName, exports)
            : undefined;
        let specific = path ? await graph.inputs(path) : undefined;
        let sliceDigest: string | undefined;
        if (
          path &&
          slice &&
          (await Promise.all(slice.omitted.map((specifier) => canOmit(path, specifier)))).every(Boolean)
        ) {
          const separate = createModuleGraph(root, {
            ...reader,
            module: (file, text) => reader.module(file, file === join(root, path) ? slice.source : text),
          });
          const narrowed = await separate.inputs(path);
          if (!narrowed.open.length) {
            specific = narrowed;
            sliceDigest = Bun.SHA256.hash(slice.source, "hex");
          }
        }
        const forComponent = component ? await graph.inputs(component) : undefined;
        const files = [
          ...configInputs,
          ...(specific?.modules ?? []).filter((file) => !sliceDigest || file !== path),
          ...(specific?.named ?? []),
          ...(forComponent?.modules ?? []),
          ...(forComponent?.named ?? []),
        ];
        const packages = [...configPackages, ...(specific?.packages ?? []), ...(forComponent?.packages ?? [])];
        const open = configOpen || !!specific?.open.length || !!forComponent?.open.length;
        return {
          id: story.id,
          file: path,
          title: story.title,
          name: story.name,
          files: [...new Set(files)],
          boundaries: options.boundaries,
          runtimeKey: JSON.stringify([
            story.title,
            story.name,
            story.tags,
            story.importPath,
            story.exportName,
            story.rawComponentPath,
            sliceDigest,
            [...new Set(packages)].sort(),
          ]),
          hasUnresolvedInputs: !local || !path || (open && !options.boundaries?.length),
        };
      }),
    );
  } finally {
    await Promise.all([reader.close(), api.close()]);
  }
}

export function createStorybookAdapter(options: IStorybookAdapterOptions): ITestAdapter {
  const root = resolve(options.root);
  const settings = { ...options, root };
  const fromProject = createRequire(join(root, "package.json"));
  const runner = fromProject.resolve("@alexgorbatchev/storybook-test-runner-bun");
  const runnerManifest = join(dirname(runner), "../package.json");
  const manifest: unknown = existsSync(runnerManifest) ? JSON.parse(readFileSync(runnerManifest, "utf8")) : undefined;
  const runnerVersion = isRecord(manifest) ? manifest["version"] : undefined;
  const configDir = options.configDir ?? ".storybook";
  const configFiles = ["main", "preview", "test-runner"].flatMap((file) =>
    EXTENSIONS.map((extension) => join(configDir, `${file}.${extension}`)),
  );
  const sharedFiles = [
    "package.json",
    "bun.lock",
    "bun.lockb",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "tsconfig.json",
    ...EXTENSIONS.map((extension) => `vite.config.${extension}`),
    ...configFiles,
    ...(options.sharedFiles ?? []),
  ];
  return {
    key: "storybook/1",
    sharedFiles,
    get runtimeKey() {
      return JSON.stringify([
        Bun.revision,
        process.platform,
        process.arch,
        options.runtimeIdentity ?? (typeof options.url === "string" ? options.url : null),
        options.tags,
        configDir,
        options.timeout,
        options.workers,
        options.isolation,
        runnerVersion,
        runtimeDigest(options.runtimeEnv),
      ]);
    },
    async discover() {
      const url = await runnerUrl(settings);
      const discovery = await invoke<IIndexedStory[]>(runner, url, settings);
      if (!("report" in discovery)) throw new Error("Storybook discovery did not report.");
      return discoverInputs(settings, discovery.report, configFiles, url);
    },
    async run(ids, signal): Promise<IAdapterRun> {
      if (!ids.length) return { results: [] };
      const wanted = new Set(ids);
      const run = await invoke<ITestResult[]>(runner, await runnerUrl(settings), settings, [...wanted], signal);
      if ("partial" in run) {
        return {
          results: run.partial,
          wasInterrupted: true,
          canReusePartialPasses: run.partial.length > 0,
        };
      }
      const results = run.report;
      const confirmed = results.filter(({ id }) => wanted.has(id));
      return { results: confirmed, wasInterrupted: confirmed.length !== results.length };
    },
  };
}
