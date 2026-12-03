import { EMPTY_TEST_INPUTS } from "./constants";
import { diffImports } from "./diffImports";
import { findEverything } from "./findEverything";
import { gitBlob } from "./gitBlob";
import { judgeHunk } from "./judgeHunk";
import { toRanges } from "./lineRanges";
import { lostExports } from "./lostExports";
import { isScript, isTestFile } from "./pathKinds";
import { parseHunks } from "./parseHunks";
import { readCoverageMap } from "./readCoverageMap";
import { selectByImports } from "./selectByImports";
import type {
  ICoverageMap,
  IParsedSource,
  IBlindTest,
  IBlock,
  IEverythingRule,
  IFileComparison,
  IHotSelection,
  IHunk,
  IPathJudgement,
  ISelectedFile,
  ITestInputs,
} from "./types";

const UNJUDGED_REASON = "it failed, ran other lines in a second run or left no coverage when the map was built";

export const NO_MAP_REASON = "no coverage map for this commit or one before it (bun-affected map build makes one)";

export interface ISelectByLinesOptions {
  changed: readonly string[];
  tests: readonly string[];
  map?: ICoverageMap;
  everything: readonly IEverythingRule[];
  inputs: (test: string) => Promise<ITestInputs>;
  exists: (path: string) => boolean;
  /** A changed path at the map's commit, now, and the differences between the two (`git diff -U0`). */
  compare: (path: string) => IFileComparison;
  /** The module through which a test can run code coverage does not see ({@link runsUnseen}), if any. */
  unseen: (test: string) => Promise<string | undefined>;
  /** The file of the project that `specifier` names in an import of `from`, relative to the root; nothing for a package or a file that is not there. */
  resolve: (from: string, specifier: string) => string | undefined;
  /** Whether the test file lists a folder ({@link listsFolders}): it then runs for any change under its top folder. */
  lists: (test: string) => Promise<boolean>;
  /** Parses the text of a file at `path` ({@link createSourceReader}), sharing the parse with the module graph. */
  parse: (path: string, text: string) => Promise<IParsedSource>;
  /** The runner records the app's runtime coverage, including code outside the test process. */
  hasExternalCoverage?: boolean;
  /** What the path summary says about a path chosen by imports because there is no map. */
  noMapReason?: string;
}

/**
 * The tests of `tests` that a change needs, by the lines it touches: the differences between the map's commit and the
 * working tree, each widened to the block it sits in, select the tests that ran a line of that block.
 *
 * What the map cannot judge is chosen by the import graph instead, and the selection says so per path: a file the map
 * has no record of (new, not a script, never loaded), a test that can run code in another process (coverage sees one
 * process), and a test that failed, ran other lines the second time or left no coverage when the map was built. A test
 * that lists a folder runs for every change under its top folder, since what it finds there is its input. Without a
 * map the import graph chooses everything, as {@link selectByImports} does.
 */
export async function selectByLines(options: ISelectByLinesOptions): Promise<IHotSelection> {
  const { tests, map } = options;
  const changed = [...new Set(options.changed.filter(Boolean))].sort();
  const chosen = new Map<string, string[]>();
  const select = (found: readonly string[], because: string): number => {
    for (const test of found) {
      chosen.set(test, [...(chosen.get(test) ?? []), because]);
    }
    return found.length;
  };
  const files = (): ISelectedFile[] =>
    tests.filter((test) => chosen.has(test)).map((file) => ({ file, because: chosen.get(file) ?? [] }));
  const graphs = new Map<string, ITestInputs>();
  const loadGraphs = async (): Promise<void> => {
    const all = await Promise.all(tests.map(options.inputs));
    tests.forEach((test, at) => graphs.set(test, all[at] ?? EMPTY_TEST_INPUTS));
  };
  const graphOf = (test: string): ITestInputs => graphs.get(test) ?? EMPTY_TEST_INPUTS;
  /** Tests the import graph says `path` can affect. */
  const reached = (path: string, among: readonly string[]): string[] =>
    among.filter((test) => {
      const inputs = graphOf(test);
      return (
        inputs.modules.includes(path) ||
        inputs.named.includes(path) ||
        (!options.exists(path) && inputs.open.some((why) => why.includes("a module that cannot be found")))
      );
    });

  const paths: IPathJudgement[] = [];
  if (!map) {
    const byImports = await selectByImports({
      changed,
      tests,
      inputs: options.inputs,
      exists: options.exists,
      everything: options.everything,
      shouldRunAllOnChange: options.hasExternalCoverage,
    });
    if (byImports.everything.length) {
      return { everything: byImports.everything, files: byImports.files, paths, blind: [] };
    }
    await loadGraphs();
    for (const path of changed) {
      const why = options.noMapReason ?? NO_MAP_REASON;
      paths.push({ path, by: "graph", why, tests: select(reached(path, tests), path) });
    }
    return { everything: [], files: files(), paths, blind: [] };
  }
  const about = { revision: map.revision, builtAt: map.builtAt };
  const everything = changed.flatMap((path) => findEverything(options.everything, path, true) ?? []);
  if (everything.length) {
    return { map: about, everything, files: tests.map((file) => ({ file, because: [] })), paths, blind: [] };
  }

  const reader = readCoverageMap(map);
  const comparisons = new Map<string, IFileComparison>();
  const compare = (path: string): IFileComparison => {
    const known = comparisons.get(path) ?? options.compare(path);
    comparisons.set(path, known);
    return known;
  };
  /** Whether the lines of `path` can be judged: the map ran a copy of it that is still there, and it is no test. */
  const isJudgeable = (path: string): boolean => {
    if (!isScript(path) || isTestFile(path) || !reader.has(path) || !options.exists(path)) {
      return false;
    }
    const { old, now } = compare(path);
    return old !== undefined && now !== undefined && gitBlob(old) === reader.blob(path);
  };
  // The files to judge are parsed before the module graph reads the project, so the graph finds them parsed.
  await Promise.all(
    changed.filter(isJudgeable).flatMap((path) => {
      const { old = "", now = "" } = compare(path);
      return [options.parse(path, old), options.parse(path, now)];
    }),
  );
  await loadGraphs();
  // An external report can see the application process. When it cannot judge a path or test, spec imports alone
  // cannot establish that the runtime code is unrelated.
  const graphTargets = (path: string): readonly string[] =>
    options.hasExternalCoverage ? tests : reached(path, tests);
  const [unseen, lists] = await Promise.all([
    Promise.all(
      tests.map(async (test) =>
        reader.isJudged(test) && !options.hasExternalCoverage ? options.unseen(test) : undefined,
      ),
    ),
    Promise.all(tests.map(options.lists)),
  ]);
  // A missing record leaves the test to conservative selection for every path.
  const blindTests: IBlindTest[] = tests.flatMap((test, at) => {
    if (!reader.isJudged(test)) {
      return [{ test, why: UNJUDGED_REASON }];
    }
    const unseenBy = unseen[at];
    return unseenBy === undefined ? [] : [{ test, why: `it can run code in another process (${unseenBy})` }];
  });
  const blind = blindTests.map(({ test }) => test);
  const listing = tests.filter((_, at) => lists[at]);
  for (const path of changed) {
    select(
      listing.filter((test) => path.startsWith(test.slice(0, test.indexOf("/") + 1))),
      `${path} (the test lists a folder, so a file near it may be its input)`,
    );
    if (isTestFile(path) || (options.hasExternalCoverage && tests.includes(path))) {
      paths.push({ path, by: "itself", why: "a test file", tests: select(reached(path, tests), path) });
      continue;
    }
    if (!reader.has(path)) {
      const why = !isScript(path)
        ? "not a script"
        : compare(path).old === undefined
          ? "new since the map"
          : "no test loaded it when the map was built";
      paths.push({ path, by: "graph", why, tests: select(graphTargets(path), path) });
      continue;
    }
    const unseen = select(
      options.hasExternalCoverage ? blind : reached(path, blind),
      options.hasExternalCoverage
        ? `${path} (no runtime coverage for this test)`
        : `${path} (by imports: the map cannot speak for this test)`,
    );
    const graph = (why: string): void => {
      paths.push({ path, by: "graph", why, tests: select(graphTargets(path), path) });
    };
    if (!options.exists(path)) {
      paths.push({
        path,
        by: "lines",
        why: "deleted: every test that loaded it",
        tests: select(reader.loaded(path), `${path} (deleted)`) + unseen,
      });
      continue;
    }
    const { old = "", now = "", diff } = compare(path);
    if (!isJudgeable(path)) {
      graph("the map was built from another copy of this file");
      continue;
    }
    const hunks = parseHunks(diff);
    if (hunks.length === 0) {
      graph("it differs, but in no line");
      continue;
    }
    const [parsedOld, parsedNow] = await Promise.all([options.parse(path, old), options.parse(path, now)]);
    const was = parsedOld.source;
    const is = parsedNow.source;
    const blocks: IBlock[] = [];
    const lost = lostExports(was, is);
    const whole: string[] = lost.length ? [`it no longer exports ${lost.join(", ")}`] : [];
    let hasImportChange = false;
    const followed = new Set<string>();
    const judge = (hunk: IHunk): void => {
      const judged = judgeHunk(was, is, hunk, (first, last) => reader.isExecutable(path, first, last));
      if (judged.kind === "lines") {
        blocks.push({ first: judged.first, last: judged.last });
      } else if (judged.kind === "loaded") {
        whole.push(judged.why);
      } else if (judged.kind === "imports") {
        hasImportChange = true;
      } else if (judged.kind === "uses" && !followed.has(judged.name)) {
        // The lines that use the function, each a difference of its own; one that is such a function too is followed in turn.
        followed.add(judged.name);
        for (const line of was.uses.get(judged.name) ?? []) {
          if (line < judged.first || line > judged.last) {
            judge({ oldStart: line, oldCount: 1, newStart: 1, newCount: 0 });
          }
        }
      }
    };
    hunks.forEach(judge);
    let fresh = 0;
    if (hasImportChange) {
      const moved = diffImports(was, is);
      if (moved.effects.length) {
        whole.push(`an import for its effects (${moved.effects.join(", ")})`);
      }
      // Each line that uses a name from another module now is a difference of its own.
      for (const line of moved.uses) {
        judge({ oldStart: line, oldCount: 1, newStart: 1, newCount: 0 });
      }
      // A module the file loads now runs its own statements in the tests that load the file and did not load it.
      for (const source of moved.came) {
        const target = options.resolve(path, source);
        if (target === undefined || !reader.has(target)) {
          whole.push(`it now loads ${source}, which the map has no lines of`);
          continue;
        }
        const had = new Set(reader.loaded(target));
        fresh += select(
          reader.loaded(path).filter((test) => !had.has(test)),
          `${path} (it now loads ${target}, which this test did not load)`,
        );
      }
    }
    const [firstReason] = whole;
    if (firstReason !== undefined) {
      paths.push({
        path,
        by: "lines",
        why: `every test that loaded it: ${firstReason}`,
        tests: select(reader.loaded(path), `${path} (${firstReason})`) + unseen,
      });
      continue;
    }
    const merged = toRanges(
      [
        ...new Set(
          blocks.flatMap(({ first, last }) => Array.from({ length: last - first + 1 }, (_, at) => first + at)),
        ),
      ].sort((a, b) => a - b),
    );
    let count = unseen + fresh;
    const spans: string[] = [];
    for (let at = 0; at < merged.length; at += 2) {
      const first = merged[at] ?? 0;
      const last = merged[at + 1] ?? 0;
      const span = first === last ? String(first) : `${first}-${last}`;
      spans.push(span);
      count += select(reader.ran(path, first, last), `${path}:${span}`);
    }
    paths.push({
      path,
      by: "lines",
      why: spans.length
        ? `lines ${spans.join(", ")}`
        : "nothing that runs changed (comments, types, new functions or added imports)",
      tests: count,
    });
  }
  return { map: about, everything: [], files: files(), paths, blind: blindTests };
}
