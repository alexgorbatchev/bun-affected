import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runAdapterProcess, runtimeDigest } from "./adapterProcess";
import { createModuleGraph } from "./createModuleGraph";
import { createSourceReader } from "./createSourceReader";
import { isRecord } from "./isRecord";
import type { IAdapterRun, IConfiguredAdapterOptions, IDiscoveredTest, ITestAdapter } from "./testAdapter";

const RUNNER = fileURLToPath(new URL("./vitestRunner.mjs", import.meta.url));
const CONFIGS = ["vitest", "vite"].flatMap((name) =>
  ["js", "cjs", "mjs", "ts", "cts", "mts"].map((extension) => `${name}.config.${extension}`),
);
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

interface IVitestFile {
  id: string;
  file: string;
  project: string;
  setup: string[];
  config: string[];
  hasAliases: boolean;
}

interface IVitestReport extends Partial<IAdapterRun> {
  files: IVitestFile[];
}

function inside(root: string, path: string): string | undefined {
  const local = relative(root, resolve(root, path));
  return local && local !== ".." && !local.startsWith("../") ? local : undefined;
}

async function invoke(
  root: string,
  executable: string,
  runner: string,
  settings: IConfiguredAdapterOptions,
  ids?: readonly string[],
  signal?: AbortSignal,
): Promise<IVitestReport> {
  const directory = await mkdtemp(join(tmpdir(), "bun-affected-vitest-"));
  try {
    const options = join(directory, "options.json");
    const reportPath = join(directory, "report.json");
    const report = Bun.file(reportPath);
    await Bun.write(options, JSON.stringify({ config: settings.config, ids }));
    const { exitCode, stdout, stderr } = await runAdapterProcess(
      settings,
      [executable, RUNNER, runner, options, reportPath],
      {
        phase: ids ? "run" : "discover",
        cwd: root,
        env: process.env,
        signal,
      },
    );
    if (!(await report.exists())) {
      if (ids && signal?.aborted) return { files: [], results: [], wasInterrupted: true };
      const status = `code ${exitCode}`;
      const diagnostic = stderr.trim() || stdout.trim();
      throw new Error(
        [`Vitest exited with ${status} before reporting results.`, diagnostic].filter(Boolean).join("\n"),
      );
    }
    const result = (await report.json()) as IVitestReport;
    if (ids && exitCode !== 0 && !result.results?.some(({ outcome }) => outcome === "failed")) {
      return { ...result, diagnostic: stderr.trim() || stdout.trim() || undefined };
    }
    return result;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function discoverInputs(
  root: string,
  options: IConfiguredAdapterOptions,
  report: IVitestReport,
): Promise<IDiscoveredTest[]> {
  const reader = createSourceReader();
  try {
    const graph = createModuleGraph(root, reader);
    return await Promise.all(
      report.files.map(async (test) => {
        const paths = [test.file, ...test.setup, ...test.config].map((path) => inside(root, path));
        const graphs = await Promise.all(paths.flatMap((path) => (path ? [graph.inputs(path)] : [])));
        const boundaries = [...(options.boundaries ?? []), ...(options.projectBoundaries?.[test.project] ?? [])];
        return {
          id: test.id,
          file: paths[0],
          files: [
            ...new Set(graphs.flatMap(({ modules, named }) => [...modules, ...named])),
            ...(paths[0] ? [join(dirname(paths[0]), "__snapshots__", `${basename(paths[0])}.snap`)] : []),
          ],
          boundaries,
          runtimeKey: JSON.stringify([...new Set(graphs.flatMap(({ packages }) => packages))].sort()),
          hasUnresolvedInputs:
            paths.includes(undefined) ||
            (!boundaries.length && (test.hasAliases || graphs.some(({ open }) => open.length))),
        };
      }),
    );
  } finally {
    await reader.close();
  }
}

export function createVitestAdapter(options: IConfiguredAdapterOptions): ITestAdapter {
  const root = resolve(options.root);
  const executable = options.runtime === "bun" ? process.execPath : Bun.which("node");
  if (!executable) {
    throw new Error("The Vitest adapter requires Node.js on PATH.");
  }
  const runtimeVersion =
    options.runtime === "bun" ? Bun.version : Bun.spawnSync([executable, "--version"]).stdout.toString().trim();
  const fromProject = createRequire(join(root, "package.json"));
  const runner = fromProject.resolve("vitest/node");
  const manifest: unknown = fromProject("vitest/package.json");
  const version = isRecord(manifest) ? manifest["version"] : undefined;
  return {
    key: "vitest/1",
    sharedFiles: [
      ...COMMON_INPUTS,
      ...CONFIGS,
      ...(options.config ? [options.config] : []),
      ...(options.sharedFiles ?? []),
    ],
    get runtimeKey() {
      return JSON.stringify([
        version,
        options.runtime ?? "node",
        runtimeVersion,
        process.platform,
        process.arch,
        runtimeDigest(options.runtimeEnv),
        options.config,
        options.runtimeIdentity,
      ]);
    },
    async discover() {
      return discoverInputs(root, options, await invoke(root, executable, runner, options));
    },
    async run(ids, signal) {
      if (!ids.length) {
        return { results: [] };
      }
      const result = await invoke(root, executable, runner, options, ids, signal);
      return { results: result.results ?? [], wasInterrupted: result.wasInterrupted, diagnostic: result.diagnostic };
    },
  };
}
