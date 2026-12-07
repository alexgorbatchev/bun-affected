#!/usr/bin/env bun
import { availableParallelism } from "node:os";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { buildStoredMap } from "./buildStoredMap";
import { formatFiles, toJson } from "./formatAffected";
import { loadConfig } from "./loadConfig";
import { queryCoverage } from "./queryCoverage";
import { readRunEvidence, runWithEvidence } from "./runWithEvidence";
import { selectAffected, type SelectionMode } from "./selectAffected";
import type { IAffectedResult } from "./types";

const MODES: readonly SelectionMode[] = ["hot", "imports"];

function isMode(value: unknown): value is SelectionMode {
  return MODES.some((mode) => mode === value);
}

function modeOf(value: unknown): SelectionMode {
  return isMode(value) ? value : "hot";
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function passThrough(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

interface IListArgs {
  base?: string;
  json?: boolean;
  why?: boolean;
  ids?: boolean;
  mode?: string;
}

interface IRunArgs {
  base?: string;
  mode?: string;
  testArgs: string[];
}

interface IMapBuildArgs {
  commit?: string;
  jobs?: number;
  json?: boolean;
}

interface ICoverageArgs {
  file?: string;
  symbol?: string;
  diff?: string;
  lcov?: string;
  revision?: string;
  json?: boolean;
}

async function coverageCommand({ file, symbol, diff, lcov, revision, json }: ICoverageArgs): Promise<void> {
  if ((file === undefined) === (diff === undefined) || (symbol && !file)) {
    throw new Error("Choose a file, optionally with --symbol, or use --diff <base>.");
  }
  const result = await queryCoverage({
    root: process.cwd(),
    target: file === undefined ? { diff: diff ?? "HEAD" } : { file, symbol },
    lcov,
    revision,
  });
  if (json) {
    console.log(JSON.stringify(result));
    return;
  }
  let observed = 0;
  let stale = 0;
  let unobserved = 0;
  let unverified = 0;
  let lines = 0;
  let branches = 0;
  let functions = 0;
  const available = new Set<string>();
  for (const entry of result.files) {
    observed += Number(entry.state === "observed");
    stale += Number(entry.state === "stale");
    unobserved += Number(entry.state === "unobserved");
    unverified += Number(entry.state === "unverified");
    lines += entry.lines.length;
    branches += entry.branches.length;
    functions += entry.functions.length;
    entry.available.forEach((kind) => available.add(kind));
  }
  const counts = [
    available.has("line") ? `${lines} ${lines === 1 ? "line" : "lines"}` : "",
    available.has("branch") ? `${branches} ${branches === 1 ? "branch" : "branches"}` : "",
    available.has("function") ? `${functions} ${functions === 1 ? "function" : "functions"}` : "",
  ].filter(Boolean);
  const gaps = counts.length ? `\nUncovered: ${counts.join(", ")}` : "";
  const detail = observed || result.needsFreshCoverage ? "\nUse --json for details." : "";
  const action = result.needsFreshCoverage ? "\nFresh coverage or a verified revision is needed." : "";
  console.log(
    `Coverage files: ${observed} observed, ${stale} stale, ${unobserved} unobserved, ${unverified} unverified${gaps}${action}${detail}`,
  );
}

function selectionCount(result: IAffectedResult): string {
  return `selected ${result.files.length}/${result.total}`;
}

function fallbackSummary(result: IAffectedResult): string {
  if (result.everything.length) {
    return "; suite fallback";
  }
  if (result.fallbacks.length) {
    return result.map ? "; import fallback" : "; no coverage map";
  }
  return "";
}

async function listCommand(args: IListArgs): Promise<void> {
  const root = process.cwd();
  const result = await selectAffected({ root, base: args.base, mode: modeOf(args.mode) });
  if (args.json) {
    console.log(toJson(result, true));
    return;
  }
  const fallback = fallbackSummary(result);
  console.log(`${selectionCount(result)}${fallback}${fallback && !args.why ? "; bun-affected list --why" : ""}`);
  if (args.ids || args.why) {
    for (const line of formatFiles(result, args.why === true)) {
      console.log(line);
    }
  }
}

async function runCommand(args: IRunArgs): Promise<void> {
  const root = process.cwd();
  const selection = await selectAffected({ root, base: args.base, mode: modeOf(args.mode) });
  const run = await runWithEvidence(root, selection, args.testArgs);
  const summary = selectionCount(selection);
  const fallback = fallbackSummary(selection);
  if (!selection.files.length) {
    console.log(`${summary}; no work${fallback}${fallback ? "\nbun-affected details" : ""}`);
    return;
  }
  const failures = run.results.filter(({ outcome }) => outcome === "failed");
  const shown = failures.slice(0, 2).map(({ id }) => {
    const display = id.replaceAll(/[^\x20-\x7e]/gu, "?");
    return display.length > 40 ? `${display.slice(0, 37)}...` : display;
  });
  const omitted = failures.length - shown.length;
  const failureDetail = shown.length ? ` (${shown.join(", ")}${omitted ? `, +${omitted}` : ""})` : "";
  const details = run.exitCode || fallback ? "\nbun-affected details" : "";
  console.log(
    `${summary}; passed ${run.passed}; failed ${run.failed}${failureDetail}; remaining ${run.remaining}${fallback}${details}`,
  );
  process.exitCode = run.exitCode;
}

async function mapBuildCommand(args: IMapBuildArgs): Promise<void> {
  const root = process.cwd();
  const config = await loadConfig(root);
  const built = await buildStoredMap({
    root,
    config,
    commit: args.commit,
    jobs: args.jobs ?? availableParallelism(),
  });
  const sources = Object.keys(built.map.sources).length;
  if (args.json) {
    console.log(
      JSON.stringify(
        {
          revision: built.revision,
          tests: built.map.tests.length,
          sources,
          failed: built.failed,
          unsteady: built.unsteady,
          kept: built.path,
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log(
    `map ${built.revision.slice(0, 7)}: ${built.map.tests.length} test files, ${sources} sources, ${built.failed.length} failed, ${built.unsteady.length} unsteady`,
  );
}

const baseOption = {
  type: "string",
  describe: "The ref a change is compared with (default: the configured base, origin/main, then origin/master)",
} as const;

const modeOption = {
  type: "string",
  choices: MODES,
  default: "hot",
  describe: "hot judges by the lines a change touches when a map exists; imports follows imports only",
} as const;

await yargs(hideBin(process.argv))
  .scriptName("bun-affected")
  .parserConfiguration({ "populate--": true })
  .command("map", "Work with the per-test coverage map", (map) =>
    map
      .command(
        "build",
        "Run each test file alone with coverage and keep the map of a commit",
        (build) =>
          build
            .option("commit", { type: "string", describe: "The commit to build the map of (default: HEAD)" })
            .option("jobs", { type: "number", describe: "Test files that run at once (default: the CPU count)" })
            .option("json", {
              type: "boolean",
              describe: "Print the result as JSON, with the names of the files left out",
            }),
        (args) => mapBuildCommand({ commit: textOf(args.commit), jobs: numberOf(args.jobs), json: args.json === true }),
      )
      .demandCommand(1),
  )
  .command(
    "coverage [file]",
    "Inspect gaps in saved coverage without running tests",
    (coverage) =>
      coverage
        .positional("file", { type: "string", describe: "Project-relative source path" })
        .option("symbol", {
          type: "string",
          describe: "Limit the query to a named JavaScript or TypeScript declaration",
        })
        .option("diff", {
          type: "string",
          describe: "Inspect the current lines changed since the merge base of this ref",
        })
        .option("lcov", { type: "string", describe: "Read an LCOV report in place of a saved Bun coverage map" })
        .option("revision", { type: "string", describe: "Commit recorded by the report or saved Bun map" })
        .option("json", {
          type: "boolean",
          describe: "Show locations, source status and any recorded test attribution",
        }),
    (args) =>
      coverageCommand({
        file: textOf(args.file),
        symbol: textOf(args.symbol),
        diff: textOf(args.diff),
        lcov: textOf(args.lcov),
        revision: textOf(args.revision),
        json: args.json === true,
      }),
  )
  .command(
    "list",
    "Summarize the test files a change affects",
    (list) =>
      list
        .option("base", baseOption)
        .option("ids", { type: "boolean", describe: "Show the selected file IDs" })
        .option("why", { type: "boolean", describe: "Add up to three reasons to each file, on its line" })
        .option("json", {
          type: "boolean",
          describe: "Print JSON, for programs: every file with its reasons, the map used and the fallbacks",
        })
        .option("mode", modeOption),
    (args) =>
      listCommand({
        base: textOf(args.base),
        json: args.json === true,
        why: args.why === true,
        ids: args.ids === true,
        mode: textOf(args.mode),
      }),
  )
  .command(
    "run [-- <bun test args>]",
    "Print a summary line and run the test files a change affects with bun test",
    (run) => run.option("base", baseOption).option("mode", modeOption),
    (args) =>
      runCommand({
        base: textOf(args.base),
        mode: textOf(args.mode),
        testArgs: passThrough(args["--"]),
      }),
  )
  .command(
    "details [id]",
    "Show exact selection and outcomes from a saved run",
    (details) =>
      details
        .positional("id", { type: "string" })
        .option("logs", { type: "boolean", describe: "Print the full runner log" }),
    async (args) => {
      const file = await readRunEvidence(process.cwd(), textOf(args.id), args.logs ? "runner.log" : "result.json");
      await Bun.write(Bun.stdout, file);
      if (!args.logs) {
        console.log();
      }
    },
  )
  .demandCommand(1)
  .strict()
  .fail((message, error) => {
    console.error(error ? error.message : message);
    process.exit(1);
  })
  .help()
  .parseAsync();
