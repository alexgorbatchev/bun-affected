/** File contents by path, relative to a project root. */
export type FileContents = Readonly<Record<string, string>>;

/** A glob, or a regular expression tested against the path. A glob that starts with `!` excludes. */
export type PathPattern = string | RegExp;

/** What a configured rule matches: one pattern or a list of them. */
export type PathMatch = PathPattern | readonly PathPattern[];

export type PathPredicate = (path: string) => boolean;

/** Whether a line, or lines from `first` to `last`, hold anything. */
export type LinesPredicate = (first: number, last: number) => boolean;

export type LinePredicate = (line: number) => boolean;

/** The line, counted from 1, that an offset into a text lies on. */
export type LineOfOffset = (offset: number) => number;

/** Lines `first` to `last` of a file. */
export interface IBlock {
  first: number;
  last: number;
}

/** A change to the paths a rule matches selects every test file. */
export interface IEverythingRule {
  match: PathMatch;
  /** What the matched paths are, as the selection reports it. */
  reason: string;
  /**
   * With a coverage map, a script that matches is judged by the lines it changed like any other source. A match that
   * is not a script, which no coverage can speak for, still selects every test file.
   */
  scriptsByLines?: boolean;
  /** The reason reported for a match that is not a script when `scriptsByLines` is set. Defaults to `reason`. */
  otherReason?: string;
}

/** Tuning of the coverage map. */
export interface IMapSettings {
  /** Maps kept in the map directory, the newest by when they were built. Default 12. */
  keep?: number;
  /** Commits before HEAD looked through for a map. Default 400. */
  ancestors?: number;
  /** A test file that took no longer than this many seconds runs twice while the map is built. Default 20. */
  runTwiceSeconds?: number;
  /** Per-test timeout, in milliseconds, of the runs that build the map. Default 30000. */
  timeoutMs?: number;
}

/** Runs an external suite. Commands are argument arrays, executed from the project root without a shell. */
export interface ITestRunner {
  /** Command prefix for running selected files. Runner arguments and explicit paths are appended. */
  run: readonly string[];
  /** Command prefix for running one explicit file and writing source-level LCOV to BUN_AFFECTED_LCOV. */
  coverage: readonly string[];
}

/** The configuration a project writes, in `bun-affected.config.ts` or under `bun-affected` in package.json. */
export interface IAffectedConfig {
  /** Globs of the test files, relative to the project root. Default: `*.test.*`, `*.spec.*`, `*_test.*` and `*_spec.*`. */
  tests?: string | readonly string[];
  /** Folders, relative to the project root, that a string naming a file is resolved against. Default: the root. */
  sourceRoots?: readonly string[];
  /** Paths that select every test file. Replaces {@link DEFAULT_EVERYTHING}; spread it to extend. */
  everything?: readonly IEverythingRule[];
  /** Where maps are kept, relative to the project root. Default `.cache/bun-affected`. */
  mapDir?: string;
  /** The ref a change is compared with. Default `origin/main`, or `origin/master` when there is no `origin/main`. */
  base?: string;
  map?: IMapSettings;
  runner?: ITestRunner;
}

export interface IResolvedMapSettings {
  keep: number;
  ancestors: number;
  runTwiceSeconds: number;
  timeoutMs: number;
}

export interface IResolvedConfig {
  /** Absolute path of the project root. */
  root: string;
  /** Absolute path of the configuration file, when the configuration came from one. */
  configPath?: string;
  tests: readonly string[];
  sourceRoots: readonly string[];
  everything: readonly IEverythingRule[];
  /** Absolute path. */
  mapDir: string;
  base?: string;
  map: IResolvedMapSettings;
  runner?: ITestRunner;
}

/** What a test file's result can depend on, read from the module graph. */
export interface ITestInputs {
  /** Modules of the project the test loads, itself included, relative to the root and sorted. */
  modules: string[];
  /**
   * Files of the project outside `modules` that an open module of the test names in a string, with the modules they
   * load in turn, relative to the root and sorted.
   */
  named: string[];
  /** Installed packages the modules load, as `name@version`, sorted. */
  packages: string[];
  /** Environment variables the modules read by name, sorted. */
  env: string[];
  /** Why the graph is not the whole of what the test depends on: `<module>: <what it can reach>`. Empty for a closed test. */
  open: string[];
}

export interface IModuleGraph {
  inputs: (test: string) => Promise<ITestInputs>;
  /** The files of the project that `path` loads or names itself, relative to the root. */
  loads: (path: string) => Promise<string[]>;
  /** What the script at `path` (relative to the root) says it does; nothing for a file that is not a script or not there. */
  module: (path: string) => Promise<IModuleFacts | undefined>;
}

/** What one module's source says it loads, reads and can reach. */
export interface IModuleFacts {
  /** The modules it loads by a fixed name, in order of appearance. */
  imports: string[];
  /** Files read by a fixed path next to the module, relative to the module. */
  files: string[];
  /** The strings in the code that read as paths to files. */
  paths: string[];
  /** Environment variables it reads by name. */
  env: string[];
  /** What the module can reach outside the module graph. */
  reaches: string[];
  /** It starts processes (`Bun.spawn`, `child_process`, `worker_threads`, `node:vm`, `node:cluster`). */
  startsProcess: boolean;
  /** It constructs a `Worker`. */
  startsWorker: boolean;
  /** It lists folders (`readdir`, a glob) and reads where it is itself (`import.meta.dir`, the working directory). */
  listsFolders: boolean;
}

/** A source parsed once and read both ways: for judging its lines and for the module graph. */
export interface IParsedSource {
  source: IReadSource;
  module: IModuleFacts;
}

export interface IEverythingPath {
  path: string;
  what: string;
}

export interface ISelectedFile {
  file: string;
  /** The changed paths, or lines of them, that selected the file. Empty when every file is selected. */
  because: string[];
}

export interface ISelection {
  /** Changed paths that select every test file, with what they are; empty when the graph chose. */
  everything: IEverythingPath[];
  files: ISelectedFile[];
  /** Changed paths that no longer exist. */
  deleted: string[];
}

export interface IChangedPaths {
  base: string;
  /** The merge base of `base` and HEAD. */
  commit: string;
  /** Every path that differs from the merge base in the working tree, untracked files included. */
  paths: string[];
}

/** The lines of one source file and who ran them. */
export interface ISourceHits {
  /** Git's name for the content the line numbers belong to. */
  blob: string;
  /** Every executable line, as ranges: first, last, first, last. */
  lines: number[];
  /** Lines by who ran them: a set of tests (one bit per entry of `tests`, base64) and the ranges exactly that set ran. */
  hits: [tests: string, lines: number[]][];
}

export interface ICoverageMap {
  version: number;
  /** The commit the map was built from. */
  revision: string;
  builtAt: string;
  /** Bun build and platform the tests ran on. */
  runtime: string;
  /** Free-form notes about how the tests ran, kept with the map. */
  notes?: Record<string, string>;
  /** Test files, relative to the project root. */
  tests: string[];
  /** Seconds each test file took in its own process. */
  seconds: number[];
  /** Tests (by index) the map cannot speak for: they failed, ran other lines the second time, or left no coverage. */
  unjudged: number[];
  sources: Record<string, ISourceHits>;
}

/** The executable and the executed lines of one source, in one run. */
export interface ILineHits {
  lines: number[];
  hit: number[];
}

/** One difference of `git diff -U0`: lines `oldStart…` of the old file gave way to lines `newStart…` of the new one. */
export interface IHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

export interface IImportStatement {
  first: number;
  last: number;
  isTypeOnly: boolean;
  source: string;
  names: Map<string, string>;
}

/** What one line of a source holds, read from its syntax tree. */
export interface ILineFacts {
  /** A token of the program starts or continues on the line: it is not blank, comment or JSDoc. */
  isCode: boolean;
  /** The first token of the line closes a bracket, brace or parenthesis. */
  isCloser: boolean;
  /** Every token on the line belongs to a declaration only the type checker sees. */
  isType: boolean;
  /** A function declaration of the module starts on the line. */
  isFunction: boolean;
  /**
   * A declaration of the module starts on the line that does nothing when the module loads: variables without a value,
   * with a literal or with a function, and a class without decorators or static code.
   */
  isQuiet: boolean;
  /** The name of a function the module keeps in a variable without exporting it, declared by a statement starting here. */
  kept?: string;
}

/** A source file read for judging: its lines and what they hold, its imports, exports and the uses of each name. */
export interface IReadSource {
  text: string[];
  lines: ILineFacts[];
  imports: IImportStatement[];
  /** Names the module exports as values, sorted; `* from <module>` for each module it re-exports whole. */
  exports: string[];
  /** The lines on which each name is referred to, ascending. */
  uses: Map<string, number[]>;
}

/**
 * What one difference means for choosing tests:
 * - `inert`: nothing that runs changed;
 * - `lines`: the block of the old file the difference sits in;
 * - `loaded`: the difference runs when the module loads, so it reaches every test that loaded the file;
 * - `imports`: only import statements changed;
 * - `uses`: a function the module keeps in a variable and does not export changed, so the lines that use `name` count.
 */
export type Judgement =
  | { kind: "inert" }
  | { kind: "lines"; first: number; last: number }
  | { kind: "loaded"; why: string }
  | { kind: "imports" }
  | { kind: "uses"; name: string; first: number; last: number };

export interface IPathJudgement {
  path: string;
  /** `lines` by the map, `graph` by imports, or a test file `itself`. */
  by: "lines" | "graph" | "itself";
  why: string;
  /** How many test files the path selected. */
  tests: number;
}

/** A test file the map cannot speak for, which the import graph chooses for every changed path. */
export interface IBlindTest {
  test: string;
  why: string;
}

export interface IHotSelection {
  /** The map the lines were judged by; absent when there is none and the import graph chose. */
  map?: { revision: string; builtAt: string };
  everything: IEverythingPath[];
  files: ISelectedFile[];
  paths: IPathJudgement[];
  blind: IBlindTest[];
}

export interface IFileComparison {
  /** The file at the map's commit; absent when it was not there. */
  old?: string;
  /** The file now; absent when it is gone. */
  now?: string;
  /** `git diff -U0` between the two. */
  diff: string;
}

export type MapOutcome = "ran" | "failed" | "unsteady";

/** Something the import graph judged though lines were asked for: a changed path or a test file, and why. */
export interface IFallback {
  kind: "path" | "test";
  name: string;
  why: string;
}

export interface IAffectedResult {
  /** The mode asked for. With `hot` and no map, every path is chosen by imports and listed in `fallbacks`. */
  mode: "hot" | "imports";
  /** The ref the change was compared with; nothing when a map judged the change and no ref exists. */
  base: string | null;
  /** The commit the base ref points to, nothing when there is no base. */
  baseCommit: string | null;
  /** The commit the working tree was compared with: the map's commit, or the merge base of the base ref and HEAD. */
  comparedWith: string;
  changed: string[];
  /** How many test files the project has. */
  total: number;
  files: ISelectedFile[];
  /** Changed paths that select every test file, with what they are. */
  everything: IEverythingPath[];
  deleted: string[];
  /** The map the lines were judged by, or nothing when no map was used. */
  map: { revision: string; builtAt: string } | null;
  fallbacks: IFallback[];
}
