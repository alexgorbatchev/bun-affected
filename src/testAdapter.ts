export interface IDiscoveredTest {
  /** Stable within this adapter, including runner project or browser where applicable. */
  id: string;
  file?: string;
  title?: string;
  name?: string;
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
  durationMs?: number;
  diagnostic?: string;
  isInfrastructureFailure?: boolean;
}

export interface IAdapterRun {
  results: readonly ITestResult[];
  /** Set when the runner could not finish reporting, such as after a crash or signal. */
  wasInterrupted?: boolean;
  /** Fully reported passes before a consumer-requested stop are still trustworthy. */
  canReusePartialPasses?: boolean;
  diagnostic?: string;
}

export interface ITestAdapter {
  /** Change the key when discovery, execution, or result interpretation changes. */
  key: string;
  discover: () => Promise<readonly IDiscoveredTest[]>;
  /** Shared configurations, setup, and lockfiles. Missing paths also participate in invalidation. */
  sharedFiles: readonly string[];
  /** Runner version, project configuration outside sharedFiles, environment and execution options. */
  runtimeKey: string;
  run: (ids: readonly string[], signal?: AbortSignal) => Promise<IAdapterRun>;
}

export interface IAdapterOptions {
  root: string;
  adapter: ITestAdapter;
  /** Absolute or project-relative SQLite path. Defaults to .cache/bun-affected/passes.sqlite. */
  statePath?: string;
  /** Exact selection scope for an explicitly directed run. */
  includeTest?: (test: IDiscoveredTest) => boolean;
  /** Execute the selected scope again even when current inputs already have a recorded pass. */
  shouldRerun?: boolean;
  /** Visible files in a synchronized checkout with no Git metadata. */
  visibleFiles?: () => Promise<readonly string[]>;
}

export interface IPlannedTest {
  id: string;
  file?: string;
  title?: string;
  name?: string;
  reason: "no-pass" | "inputs-changed" | "unresolved-inputs" | "retry";
  durationMs?: number;
}

export interface IAdapterPlan {
  selected: IPlannedTest[];
  total: number;
}

export interface IAdapterRunResult extends IAdapterPlan {
  results: ITestResult[];
  remaining: number;
  diagnostic?: string;
  wasInterrupted?: boolean;
  exitCode: 0 | 1 | 2;
}

export interface IAdapterRunOptions extends IAdapterOptions {
  /** Select a bounded round from the current plan, including duration limits. */
  selectBatch?: (selected: readonly IPlannedTest[]) => readonly string[];
  signal?: AbortSignal;
}

export interface IRunnerInvocation {
  phase: "discover" | "run";
  cwd: string;
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
}

export interface IRunnerProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  wasSignalled?: boolean;
}

export interface IRunnerOptions {
  /** Environment keys that affect results. Omit to key on the entire environment. */
  runtimeEnv?: readonly string[];
  /** Additional stable identity for consumer-owned setup. */
  runtimeIdentity?: string;
  /** Run a command under the consumer's process supervisor. */
  runCommand?: (command: readonly string[], options: IRunnerInvocation) => Promise<IRunnerProcessResult>;
}

export interface IConfiguredAdapterOptions extends IRunnerOptions {
  root: string;
  runtime?: "node" | "bun";
  /** Use an explicit config path instead of the runner's normal config discovery. */
  config?: string;
  /** Extra setup or generated inputs shared by all projects. */
  sharedFiles?: readonly string[];
  /** Git-visible runtime inputs beyond the module graph. */
  boundaries?: readonly string[];
  /** Additional runtime scope by resolved runner project name. */
  projectBoundaries?: Readonly<Record<string, readonly string[]>>;
}
