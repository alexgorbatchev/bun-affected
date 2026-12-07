import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { SaxesParser } from "saxes";
import type { IAdapterRun, ITestResult } from "./testAdapter";

export function readBunResults(xml: string, root: string): ITestResult[] {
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
    results.push({ id, outcome });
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
}

export async function runBunBatch({ root, ids, args, output }: IBunBatchOptions): Promise<IAdapterRun> {
  const directory = await mkdtemp(join(tmpdir(), "bun-affected-junit-"));
  const report = join(directory, "report.xml");
  try {
    const child = Bun.spawn(
      [
        process.execPath,
        "test",
        ...args,
        "--reporter=junit",
        `--reporter-outfile=${report}`,
        ...ids.map((id) => `./${id}`),
      ],
      { cwd: root, stdin: "ignore", stdout: output ?? "inherit", stderr: output ?? "inherit" },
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
