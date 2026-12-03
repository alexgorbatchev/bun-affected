import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_MAP_TIMEOUT_MS, DEFAULT_RUN_TWICE_SECONDS } from "./constants";
import { createCollector, type IRunRecord } from "./createCollector";
import { parseLcov } from "./parseLcov";
import type { ICoverageMap, ILineHits, MapOutcome } from "./types";

export interface IBuildMapOptions {
  root: string;
  /** Test files, relative to the root. */
  tests: string[];
  /** Test files that run at once. */
  jobs: number;
  /** The commit the map is built from. */
  revision: string;
  /** External test command prefix. The file path is appended and BUN_AFFECTED_LCOV names the report. */
  coverageCommand?: readonly string[];
  /** Per-test timeout of each run, in milliseconds. */
  timeoutMs?: number;
  /** The environment of each run. Defaults to this process's. */
  env?: Record<string, string | undefined>;
  /** Notes kept with the map, such as how the tests were run. */
  notes?: Record<string, string>;
  /** Where the log of each run that fails is left. Without it the logs are removed with the runs. */
  outputDir?: string;
  /** Milliseconds each test file took in an earlier run, to start the slowest first. */
  timings?: Record<string, number>;
  /** Seconds up to which a test file runs twice. */
  runTwiceSeconds?: number;
  signal?: AbortSignal;
  /** Told as each test file ends. */
  done?: (ended: number, of: number, file: string, outcome: MapOutcome) => void;
}

export interface IBuiltMap {
  map: ICoverageMap;
  /** Test files that failed or left no coverage, and are left to the import graph. */
  failed: string[];
  /** Test files whose two runs ran different lines, and are left to the import graph. */
  unsteady: string[];
}

type SpawnedRun = ReturnType<typeof Bun.spawn>;

function hitsMatch(a: Map<string, ILineHits>, b: Map<string, ILineHits>): boolean {
  return a.size === b.size && [...a].every(([path, { hit }]) => b.get(path)?.hit.join() === hit.join());
}

/**
 * Runs each of `tests` in a `bun test` process of its own with coverage, `jobs` at a time and the slowest known first,
 * and gathers what each ran. A test that fails or leaves no coverage (`failed`), or that ran other lines in a second
 * run (`unsteady`), is listed as unjudged in the map. A short test file runs twice, because a test that leaves work to
 * timers may run other lines each time; only the files that took no longer than `runTwiceSeconds` are run again, since
 * the long ones are rarely that kind of test and cost the most.
 */
export async function buildMap(options: IBuildMapOptions): Promise<IBuiltMap> {
  const { root, tests } = options;
  const isTemporary = options.outputDir === undefined;
  const output =
    options.outputDir === undefined ? mkdtempSync(join(tmpdir(), "bun-affected-")) : resolve(options.outputDir);
  const gathered = createCollector(tests);
  const failed: string[] = [];
  const unsteady: string[] = [];
  const timings = options.timings ?? {};
  const order = tests
    .map((_, index) => index)
    .sort((a, b) => (timings[tests[b] ?? ""] ?? 0) - (timings[tests[a] ?? ""] ?? 0));
  const running = new Set<SpawnedRun>();
  const stop = (): void => {
    for (const child of running) {
      child.kill();
    }
  };
  options.signal?.addEventListener("abort", stop);

  /** One run of a test file on its own; a run that passed leaves nothing behind, one that failed its log. */
  const run = async (index: number, name: string): Promise<IRunRecord> => {
    const folder = join(output, name);
    mkdirSync(folder, { recursive: true });
    const started = performance.now();
    const lcov = join(folder, "lcov.info");
    const target = `./${tests[index]}`;
    const timeoutMs = options.timeoutMs ?? DEFAULT_MAP_TIMEOUT_MS;
    const command = options.coverageCommand
      ? [...options.coverageCommand, target]
      : [
          process.execPath,
          "test",
          target,
          `--timeout=${timeoutMs}`,
          "--coverage",
          "--coverage-reporter=lcov",
          `--coverage-dir=${folder}`,
        ];
    const env = options.env ?? process.env;
    const log = Bun.file(join(folder, "log"));
    const child = Bun.spawn(command, {
      cwd: root,
      env: options.coverageCommand
        ? { ...env, BUN_AFFECTED_LCOV: lcov, BUN_AFFECTED_TEST_TIMEOUT_MS: String(timeoutMs) }
        : env,
      stdout: "ignore",
      stderr: log,
    });
    running.add(child);
    const exit = await child.exited;
    running.delete(child);
    const seconds = Math.round(performance.now() - started) / 1000;
    const report = Bun.file(lcov);
    const hits = (await report.exists()) ? parseLcov(await report.text(), root) : undefined;
    const isPassed =
      exit === 0 &&
      Boolean(hits?.size) &&
      (!options.coverageCommand || [...(hits?.values() ?? [])].some(({ hit }) => hit.length > 0));
    // The end of the log says why a run failed; its report is of no use.
    if (isPassed) {
      rmSync(folder, { recursive: true, force: true });
    } else {
      rmSync(lcov, { force: true });
    }
    return { hits, isPassed, seconds };
  };

  let next = 0;
  let ended = 0;
  const work = async (): Promise<void> => {
    while (next < order.length && !options.signal?.aborted) {
      const index = order[next++] ?? 0;
      const file = tests[index] ?? "";
      const first = await run(index, String(index));
      let outcome: MapOutcome = first.isPassed ? "ran" : "failed";
      if (
        first.isPassed &&
        first.seconds <= (options.runTwiceSeconds ?? DEFAULT_RUN_TWICE_SECONDS) &&
        !options.signal?.aborted
      ) {
        const second = await run(index, `${index}-again`);
        if (!second.isPassed || !first.hits || !second.hits || !hitsMatch(first.hits, second.hits)) {
          outcome = "unsteady";
        }
      }
      gathered.add(index, { ...first, isPassed: outcome === "ran" });
      if (outcome === "failed") {
        failed.push(file);
      }
      if (outcome === "unsteady") {
        unsteady.push(file);
      }
      options.done?.(++ended, tests.length, file, outcome);
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.max(1, Math.min(options.jobs, tests.length)) }, work));
  } finally {
    options.signal?.removeEventListener("abort", stop);
    if (isTemporary) {
      rmSync(output, { recursive: true, force: true });
    }
  }
  if (options.signal?.aborted) {
    throw new Error("the map was not built: the run was stopped");
  }
  const map = gathered.finish(
    {
      revision: options.revision,
      builtAt: new Date().toISOString(),
      runtime: `bun ${Bun.version} ${process.platform} ${process.arch}`,
      notes: options.notes,
    },
    (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined),
  );
  return { map, failed: failed.sort(), unsteady: unsteady.sort() };
}
