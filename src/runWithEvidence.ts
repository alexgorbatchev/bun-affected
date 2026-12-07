import { mkdir, open, rename } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createGitRunner } from "./git";
import { runBunBatch } from "./runBunBatch";
import type { ITestResult } from "./testAdapter";
import type { IAffectedResult } from "./types";

type EvidenceFileName = "result.json" | "runner.log";

interface IEvidence {
  version: 1;
  id: string;
  selection: IAffectedResult;
  results: readonly ITestResult[];
  passed: number;
  failed: number;
  remaining: number;
  exitCode: 0 | 1 | 2;
}

async function evidenceDirectory(root: string): Promise<string> {
  const git = createGitRunner(root);
  const directory = await git(["rev-parse", "--git-path", "bun-affected/runs"]);
  return resolve(root, directory.trimEnd());
}

export async function runWithEvidence(
  root: string,
  selection: IAffectedResult,
  args: readonly string[],
): Promise<IEvidence> {
  const directory = await evidenceDirectory(root);
  const id = Bun.randomUUIDv7();
  const runPath = join(directory, id);
  await mkdir(runPath, { recursive: true, mode: 0o700 });
  const log = await open(join(runPath, "runner.log"), "wx", 0o600);
  const ids = selection.files.map(({ file }) => file);
  const result = {
    version: 1,
    id,
    selection,
    results: [],
    passed: 0,
    failed: 0,
    remaining: 0,
    exitCode: 0,
  } satisfies IEvidence;
  let evidence: IEvidence = result;
  try {
    if (ids.length) {
      const batch = await runBunBatch({ root, ids, args, output: log.fd });
      const wanted = new Set(ids);
      const counts = new Map<string, number>();
      for (const { id } of batch.results) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const results = batch.results.filter(({ id }) => wanted.has(id) && counts.get(id) === 1);
      const hasUnexpectedResults = results.length !== batch.results.length;
      const failed = results.filter(({ outcome }) => outcome === "failed").length;
      const passed =
        batch.wasInterrupted || hasUnexpectedResults ? 0 : results.filter(({ outcome }) => outcome === "passed").length;
      const remaining = ids.length - passed - failed;
      evidence = {
        ...result,
        results,
        passed,
        failed,
        remaining,
        exitCode: failed ? 1 : remaining ? 2 : 0,
      };
    }
  } finally {
    await log.close();
  }
  await Bun.write(join(runPath, "result.json"), JSON.stringify(evidence));
  const latest = join(runPath, "latest");
  await Bun.write(latest, id);
  await rename(latest, join(directory, "latest"));
  return evidence;
}

export async function readRunEvidence(root: string, id: string | undefined, fileName: EvidenceFileName) {
  const directory = await evidenceDirectory(root);
  const latest = Bun.file(join(directory, "latest"));
  const runId = id ?? ((await latest.exists()) ? await latest.text() : "");
  if (!/^[0-9a-f-]{36}$/u.test(runId)) {
    throw new Error(runId ? "Invalid run ID." : "No saved run.");
  }
  const file = Bun.file(join(directory, runId, fileName));
  if (!(await file.exists())) {
    throw new Error("Saved run not found.");
  }
  return file;
}
