#!/usr/bin/env bun
import { availableParallelism } from "node:os";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { buildStoredMap } from "./buildStoredMap";
import { describeAffected, formatFiles, toJson } from "./formatAffected";
import { loadConfig } from "./loadConfig";
import { runAffected } from "./runAffected";
import { selectAffected, type SelectionMode } from "./selectAffected";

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
}

async function listCommand(args: IListArgs): Promise<void> {
  const root = process.cwd();
  const result = await selectAffected({ root, base: args.base, mode: modeOf(args.mode) });
  if (args.json) {
    console.log(toJson(result));
    return;
  }
  console.error(describeAffected(result));
  for (const line of formatFiles(result, false)) {
    console.log(line);
  }
}

async function runCommand(args: IRunArgs): Promise<void> {
  const root = process.cwd();
  const { result, exitCode } = await runAffected({
    root,
    base: args.base,
    mode: modeOf(args.mode),
    testArgs: args.testArgs,
  });
  console.error(describeAffected(result));
  if (exitCode === undefined) {
    console.log("No test file is affected by this change; nothing to run.");
    return;
  }
  process.exitCode = exitCode;
}

async function mapBuildCommand(args: IMapBuildArgs): Promise<void> {
  const root = process.cwd();
  const config = await loadConfig(root);
  const built = await buildStoredMap({
    root,
    config,
    commit: args.commit,
    jobs: args.jobs ?? availableParallelism(),
    done: (ended, of, file, outcome) => {
      if (outcome !== "ran" || ended % 50 === 0 || ended === of) {
        const note = outcome === "ran" ? "" : `; ${file} ${outcome} and is left to the import graph`;
        console.error(`bun-affected: map, ${ended} of ${of} test files${note}`);
      }
    },
  });
  console.log(
    JSON.stringify(
      {
        revision: built.revision,
        tests: built.map.tests.length,
        sources: Object.keys(built.map.sources).length,
        failed: built.failed,
        unsteady: built.unsteady,
        kept: built.path,
      },
      null,
      2,
    ),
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
            .option("jobs", { type: "number", describe: "Test files that run at once (default: the CPU count)" }),
        (args) => mapBuildCommand({ commit: textOf(args.commit), jobs: numberOf(args.jobs) }),
      )
      .demandCommand(1),
  )
  .command(
    "list",
    "Print the test files a change affects",
    (list) =>
      list
        .option("base", baseOption)
        .option("json", {
          type: "boolean",
          describe: "Print every file with its reason, the map used and the fallbacks",
        })
        .option("mode", modeOption),
    (args) => listCommand({ base: textOf(args.base), json: args.json === true, mode: textOf(args.mode) }),
  )
  .command(
    "run [-- <bun test args>]",
    "Run the test files a change affects with bun test",
    (run) => run.option("base", baseOption).option("mode", modeOption),
    (args) =>
      runCommand({
        base: textOf(args.base),
        mode: textOf(args.mode),
        testArgs: passThrough(args["--"]),
      }),
  )
  .demandCommand(1)
  .strict()
  .fail((message, error) => {
    console.error(error ? error.message : message);
    process.exit(1);
  })
  .help()
  .parseAsync();
