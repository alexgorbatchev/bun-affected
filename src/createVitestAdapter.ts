import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
  node: string,
  runner: string,
  config: string | undefined,
  ids?: readonly string[],
): Promise<IVitestReport> {
  const directory = await mkdtemp(join(tmpdir(), "bun-affected-vitest-"));
  try {
    const options = join(directory, "options.json");
    const reportPath = join(directory, "report.json");
    const report = Bun.file(reportPath);
    await Bun.write(options, JSON.stringify({ config, ids }));
    const child = Bun.spawn([node, RUNNER, runner, options, reportPath], {
      cwd: root,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (!(await report.exists())) {
      const status = child.signalCode ?? `code ${code}`;
      const diagnostic = stderr.trim() || stdout.trim();
      throw new Error(
        [`Vitest exited with ${status} before reporting results.`, diagnostic].filter(Boolean).join("\n"),
      );
    }
    return (await report.json()) as IVitestReport;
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
  const node = Bun.which("node");
  if (!node) {
    throw new Error("The Vitest adapter requires Node.js on PATH.");
  }
  const nodeVersion = Bun.spawnSync([node, "--version"]).stdout.toString().trim();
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
      const environment = Object.entries(process.env).sort(([left], [right]) => left.localeCompare(right));
      const digest = Bun.SHA256.hash(JSON.stringify(environment), "hex");
      return JSON.stringify([version, nodeVersion, process.platform, process.arch, digest, options.config]);
    },
    async discover() {
      return discoverInputs(root, options, await invoke(root, node, runner, options.config));
    },
    async run(ids) {
      if (!ids.length) {
        return { results: [] };
      }
      const result = await invoke(root, node, runner, options.config, ids);
      return { results: result.results ?? [], wasInterrupted: result.wasInterrupted };
    },
  };
}
