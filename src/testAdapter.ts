export interface IDiscoveredTest {
  /** Stable within this adapter, including runner project or browser where applicable. */
  id: string;
  /** Exact project-relative input paths, including the test itself. */
  files: readonly string[];
  /** Git-visible input globs for runtime inputs discovered only at execution time. */
  boundaries?: readonly string[];
  /** Per-test runtime inputs, such as resolved dependency versions. */
  runtimeKey?: string;
  /** Whether dependencies outside the declared scope can affect this test. */
  hasUnresolvedInputs?: boolean;
}

export type TestOutcome = "passed" | "failed" | "skipped";

export interface ITestResult {
  id: string;
  outcome: TestOutcome;
}

export interface IAdapterRun {
  results: readonly ITestResult[];
  /** Set when the runner could not finish reporting, such as after a crash or signal. */
  wasInterrupted?: boolean;
}

export interface ITestAdapter {
  /** Change the key when discovery, execution, or result interpretation changes. */
  key: string;
  discover: () => Promise<readonly IDiscoveredTest[]>;
  /** Shared configurations, setup, and lockfiles. Missing paths also participate in invalidation. */
  sharedFiles: readonly string[];
  /** Runner version, project configuration outside sharedFiles, environment and execution options. */
  runtimeKey: string;
  run: (ids: readonly string[]) => Promise<IAdapterRun>;
}

export interface IAdapterOptions {
  root: string;
  adapter: ITestAdapter;
  /** Absolute or project-relative SQLite path. Defaults to .cache/bun-affected/passes.sqlite. */
  statePath?: string;
}

export interface IPlannedTest {
  id: string;
  reason: "no-pass" | "inputs-changed" | "unresolved-inputs";
}

export interface IAdapterPlan {
  selected: IPlannedTest[];
  total: number;
}

export interface IAdapterRunResult extends IAdapterPlan {
  results: ITestResult[];
  remaining: number;
  exitCode: 0 | 1 | 2;
}

export interface IConfiguredAdapterOptions {
  root: string;
  /** Use an explicit config path instead of the runner's normal config discovery. */
  config?: string;
  /** Extra setup or generated inputs shared by all projects. */
  sharedFiles?: readonly string[];
  /** Git-visible runtime inputs beyond the module graph. */
  boundaries?: readonly string[];
  /** Additional runtime scope by resolved runner project name. */
  projectBoundaries?: Readonly<Record<string, readonly string[]>>;
}
