import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { runAdapterProcess } from "./adapterProcess";
import { SaxesParser } from "saxes";
import type { IAdapterRun, IRunnerOptions, ITestResult } from "./testAdapter";

export function readBunResults(xml: string, root: string, includeDuration = false): ITestResult[] {
  const results: ITestResult[] = [];
  const parser = new SaxesParser();
  let parseFailed = false;
  parser.on("error", () => {
    parseFailed = true;
  });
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
    const seconds = Number(attributes["time"]);
    results.push({
      id,
      outcome,
      ...(includeDuration && Number.isFinite(seconds) ? { durationMs: seconds * 1000 } : {}),
    });
  });
  parser.on("closetag", () => {
    depth--;
  });
  parser.write(xml).close();
  return parseFailed ? [] : results;
}

interface IBunBatchOptions {
  root: string;
  ids: readonly string[];
  args: readonly string[];
  output?: number;
  runner?: IRunnerOptions;
  signal?: AbortSignal;
}

export async function runBunBatch({ root, ids, args, output, runner, signal }: IBunBatchOptions): Promise<IAdapterRun> {
  const directory = await mkdtemp(join(tmpdir(), "bun-affected-junit-"));
  const report = join(directory, "report.xml");
  try {
    const command = [
      process.execPath,
      "test",
      ...args,
      "--reporter=junit",
      `--reporter-outfile=${report}`,
      ...ids.map((id) => `./${id}`),
    ];
    const result = runner
      ? await runAdapterProcess(runner, command, { phase: "run", cwd: root, env: process.env, signal })
      : await (async () => {
          const child = Bun.spawn(command, {
            cwd: root,
            stdin: "ignore",
            stdout: output ?? "inherit",
            stderr: output ?? "inherit",
          });
          const exitCode = await child.exited;
          return { exitCode, stdout: "", stderr: "", wasSignalled: child.signalCode !== null };
        })();
    const file = Bun.file(report);
    const results = (await file.exists()) ? readBunResults(await file.text(), root, !!runner) : [];
    // Without per-file isolation, an out-of-test error might be reported under a different file.
    const wasInterrupted =
      !!signal?.aborted ||
      !!result.wasSignalled ||
      (result.exitCode !== 0 &&
        ((runner && !args.includes("--isolate")) || !results.some(({ outcome }) => outcome === "failed")));

    return {
      results,
      wasInterrupted,
      ...(wasInterrupted && result.stderr.trim() ? { diagnostic: result.stderr.trim() } : {}),
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
