import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runAdapterProcess, runtimeDigest } from "./adapterProcess";
import { createModuleGraph } from "./createModuleGraph";
import { createSourceReader } from "./createSourceReader";
import { isRecord } from "./isRecord";
import type { IConfiguredAdapterOptions, IDiscoveredTest, ITestAdapter, ITestResult } from "./testAdapter";

const REPORTER = fileURLToPath(new URL("./playwrightReporter.cjs", import.meta.url));
const CONFIGS = ["js", "cjs", "mjs", "ts", "cts", "mts"].map((extension) => `playwright.config.${extension}`);
const COMMON_INPUTS = [
  "package.json",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "tsconfig.json",
  "jsconfig.json",
  ".env",
  ".env.test",
  ".env.local",
  ".env.test.local",
];

export interface IPlaywrightTestIdentity {
  id: string;
  file: string;
  project: string;
  titles: readonly string[];
}

export interface IPlaywrightAdapterOptions extends IConfiguredAdapterOptions {
  /** A placeholder base URL can allow discovery without launching the real server. */
  discoveryEnv?: Record<string, string>;
  /** Scope for a single test, relative to the project. Undefined uses the enclosing boundary. */
  testBoundaries?: (test: IPlaywrightTestIdentity) => readonly string[] | undefined;
  /** Native reporters to retain alongside the package result reporter. */
  reporters?: readonly string[];
}

interface IPlaywrightTest extends ITestResult {
  file: string;
  relativeFile: string;
  project: string;
  titles: string[];
}

interface IPlaywrightProject {
  name: string;
  dependencies: string[];
  teardown?: string;
  baseURL?: string;
  storageState?: string;
}

interface IPlaywrightReport {
  status: "passed" | "failed" | "timedout" | "interrupted";
  globalError: boolean;
  tests: IPlaywrightTest[];
  projects: IPlaywrightProject[];
  configFile?: string;
  hasWebServer: boolean;
  setup: string[];
}

function listLine(test: IPlaywrightTest): string {
  const parts = [`[${test.project}]`, test.relativeFile, ...test.titles];
  if (
    parts.some((part) => part !== part.trim() || /[\r\n›]/u.test(part)) ||
    /:\d+(?::\d+)?$/u.test(test.relativeFile)
  ) {
    throw new Error(`Playwright --test-list cannot represent this ID exactly: ${test.id}`);
  }
  return parts.join(" › ");
}

function inside(root: string, path: string): string | undefined {
  const local = relative(root, resolve(root, path));
  return local && local !== ".." && !local.startsWith("../") ? local : undefined;
}

async function invoke(
  root: string,
  runtime: readonly string[],
  cli: string,
  options: IPlaywrightAdapterOptions,
  selection?: readonly IPlaywrightTest[],
  signal?: AbortSignal,
): Promise<IPlaywrightReport> {
  const directory = await mkdtemp(join(tmpdir(), "bun-affected-playwright-"));
  try {
    const output = join(directory, "report.json");
    const list = join(directory, "selection.txt");
    if (selection) {
      await Bun.write(list, selection.map(listLine).join("\n"));
    }
    const command = [
      ...runtime,
      cli,
      "test",
      ...(options.config ? ["--config", options.config] : []),
      selection ? `--test-list=${list}` : "--list",
      `--reporter=${[REPORTER, ...(selection ? (options.reporters ?? []) : [])].join(",")}`,
    ];
    const { exitCode, stdout, stderr } = await runAdapterProcess(options, command, {
      phase: selection ? "run" : "discover",
      cwd: root,
      env: { ...process.env, ...(!selection && options.discoveryEnv), BUN_AFFECTED_PLAYWRIGHT_REPORT: output },
      signal,
    });
    const report = Bun.file(output);
    if (!(await report.exists()) || (!selection && exitCode !== 0)) {
      if (selection && signal?.aborted) {
        return { status: "interrupted", globalError: false, tests: [], projects: [], setup: [], hasWebServer: false };
      }
      throw new Error(
        stderr.trim() || stdout.trim() || `Playwright exited with code ${exitCode} before reporting results.`,
      );
    }
    return (await report.json()) as IPlaywrightReport;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function discoverInputs(
  root: string,
  options: IPlaywrightAdapterOptions,
  report: IPlaywrightReport,
): Promise<IDiscoveredTest[]> {
  const reader = createSourceReader();
  try {
    const graph = createModuleGraph(root, reader);
    const projects = new Map(report.projects.map((project) => [project.name, project]));
    const setupPaths = [...report.setup, ...(report.configFile ? [report.configFile] : [])];
    const configPath = report.configFile && inside(root, report.configFile);
    const configInputs = configPath ? await graph.inputs(configPath) : undefined;
    // Playwright's public reporter config returns null for an array of web servers.
    const hasWebServer =
      report.hasWebServer ||
      (
        await Promise.all(
          (configInputs?.modules ?? []).map(async (path) =>
            /\bwebServer\b/u.test(await Bun.file(join(root, path)).text()),
          ),
        )
      ).some(Boolean);
    return await Promise.all(
      report.tests.map(async (test) => {
        const names = new Set<string>();
        const visit = (name: string) => {
          if (names.has(name)) return;
          names.add(name);
          const project = projects.get(name);
          project?.dependencies.forEach(visit);
          if (project?.teardown) visit(project.teardown);
        };
        visit(test.project);
        const related = report.tests.filter((item) => names.has(item.project) && item.project !== test.project);
        const inputs = [
          test.file,
          ...related.map(({ file }) => file),
          ...setupPaths,
          ...[...names].flatMap((name) => {
            const storageState = projects.get(name)?.storageState;
            return storageState ? [storageState] : [];
          }),
        ];
        const local = inputs.map((path) => inside(root, path));
        const graphs = await Promise.all(local.flatMap((path) => (path ? [graph.inputs(path)] : [])));
        const specific = options.testBoundaries?.({
          id: test.id,
          file: relative(root, test.file),
          project: test.project,
          titles: test.titles,
        });
        const boundaries = specific ?? [
          ...(options.boundaries ?? []),
          ...[...names].flatMap((name) => options.projectBoundaries?.[name] ?? []),
        ];
        const browserRuntime = hasWebServer || [...names].some((name) => projects.get(name)?.baseURL);
        return {
          id: test.id,
          file: relative(root, test.file),
          title: test.titles.join(" › "),
          files: [...new Set(graphs.flatMap(({ modules, named }) => [...modules, ...named]))],
          boundaries,
          runtimeKey: JSON.stringify([...new Set(graphs.flatMap(({ packages }) => packages))].sort()),
          hasUnresolvedInputs:
            local.includes(undefined) ||
            (specific === undefined && !boundaries.length && browserRuntime) ||
            (!boundaries.length && graphs.some(({ open }) => open.length)),
        };
      }),
    );
  } finally {
    await reader.close();
  }
}

export function createPlaywrightAdapter(options: IPlaywrightAdapterOptions): ITestAdapter {
  const root = resolve(options.root);
  const executable = options.runtime === "bun" ? process.execPath : Bun.which("node");
  if (!executable) throw new Error("The Playwright adapter requires Node.js on PATH.");
  const runtime = options.runtime === "bun" ? [executable, "--bun"] : [executable];
  const runtimeVersion =
    options.runtime === "bun" ? Bun.revision : Bun.spawnSync([executable, "--version"]).stdout.toString().trim();
  const fromProject = createRequire(join(root, "package.json"));
  const cli = fromProject.resolve("@playwright/test/cli");
  const manifest: unknown = fromProject("@playwright/test/package.json");
  const version = isRecord(manifest) ? manifest["version"] : undefined;
  let lastDiscovery: IPlaywrightReport | undefined;
  return {
    key: "playwright/1",
    sharedFiles: [
      ...COMMON_INPUTS,
      ...CONFIGS,
      ...(options.config ? [options.config] : []),
      ...(options.sharedFiles ?? []),
    ],
    get runtimeKey() {
      return JSON.stringify([
        version,
        runtimeVersion,
        process.platform,
        process.arch,
        runtimeDigest(options.runtimeEnv),
        options.config,
        options.runtimeIdentity,
      ]);
    },
    async discover() {
      const report = await invoke(root, runtime, cli, options);
      report.tests = [...new Map(report.tests.map((test) => [test.id, test])).values()];
      for (const test of report.tests) {
        listLine(test);
      }
      const sorted = report.tests.map(listLine).sort();
      for (const [index, line] of sorted.entries()) {
        if (sorted[index + 1]?.startsWith(`${line} › `)) {
          throw new Error(`Playwright --test-list cannot distinguish the title prefix: ${line}`);
        }
      }
      lastDiscovery = report;
      return discoverInputs(root, options, report);
    },
    async run(ids, signal) {
      if (!ids.length) {
        return { results: [] };
      }
      const discovery = lastDiscovery ?? (await invoke(root, runtime, cli, options));
      const byId = new Map(discovery.tests.map((test) => [test.id, test]));
      const selected = ids.map((id) => {
        const test = byId.get(id);
        if (!test) throw new Error(`Unknown Playwright test ID: ${id}`);
        return test;
      });
      const report = await invoke(root, runtime, cli, options, selected, signal);
      const wanted = new Set(ids);
      const byOutcome = new Map<string, ITestResult>();
      for (const result of report.tests) {
        if (!wanted.has(result.id)) continue;
        const previous = byOutcome.get(result.id);
        const outcome =
          previous?.outcome === "failed" || result.outcome === "failed"
            ? "failed"
            : previous?.outcome === "skipped" || result.outcome === "skipped"
              ? "skipped"
              : "passed";
        byOutcome.set(result.id, {
          id: result.id,
          outcome,
          durationMs: (previous?.durationMs ?? 0) + (result.durationMs ?? 0),
          ...((result.diagnostic ?? previous?.diagnostic)
            ? { diagnostic: result.diagnostic ?? previous?.diagnostic }
            : {}),
        });
      }
      const results = [...byOutcome.values()];
      const wasInterrupted =
        report.globalError ||
        report.status === "interrupted" ||
        report.status === "timedout" ||
        (report.status === "failed" && !results.some(({ outcome }) => outcome === "failed"));
      return {
        results,
        wasInterrupted,
        canReusePartialPasses: signal?.aborted && report.status === "interrupted" && !report.globalError,
      };
    },
  };
}
