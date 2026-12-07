# Browser runner adoption

Two isolated consumer worktrees installed the package from GitHub. Engine UI used its native Vitest Chromium project, scoped to three representative files. Floor Plan AI used its normal nine-file Vitest Chromium project. Both also ran exact Storybook IDs from their existing Storybook indexes. The worktrees retained each project's full checks and configs.

## Minimal setup

Install a published revision, then run the adapter as the project's developer test entry point. The first successful batch populates the pass database as part of the run.

```sh
bun add -d github:alexgorbatchev/bun-affected#02838cfcd8732b22bacc23bbff4e1b41452d9bb1
```

```ts
import { createVitestAdapter, runAdapterTests } from "bun-affected";

const root = process.cwd();
const adapter = createVitestAdapter({ root, config: "vitest.browser.config.ts" });
const result = await runAdapterTests({
  root,
  adapter,
  statePath: ".state/bun-affected/passes.sqlite",
});
process.exitCode = result.exitCode;
```

Use your existing config path and keep the state file in an ignored directory. Continue running your required full checks through the project's established entry points.

Engine UI declared the public and Storybook fixture trees plus the playback workers as runtime boundaries. Its browser project uses Vite plugins to generate fixtures and supply workers. Floor Plan AI declared its public tree and browser setup tree. Both projects retained their installed browsers and providers. Scope boundary globs to the inputs the graph cannot see. Supply individual generated or ignored files through `sharedFiles`.

For Storybook, use `createStorybookAdapter({ root, url })` with the project's existing local server and installed `@alexgorbatchev/storybook-test-runner-bun`. The Engine UI sample executed one play. The Floor Plan AI sample executed two plays from the same source module and passed both. Floor Plan AI's normal Bun-launched server loaded the React preset. A Node-launched server hit a docgen preset error and timed out in the same plays through both the adapter and the native runner. Reuse the project's runner settings for suites that require custom launch options or preparation.

## Measured waits

These were individual runs on one shared development host. Each cell gives selected files, elapsed seconds, test executions, and visible output tokens, in that order. The package timings include discovery and pass verification. Test execution counts exclude discovery processes. Output was counted with the `o200k_base` tokenizer on the native baseline transcript and the trial's one-line result. Passing files from the ordinary package run fed the next selection directly.

| Scenario                                        |             Engine UI |         Floor Plan AI |
| ----------------------------------------------- | --------------------: | --------------------: |
| Existing baseline                               | 3 / 72.93 s / 1 / 138 | 9 / 15.95 s / 1 / 452 |
| First package run                               |  3 / 66.66 s / 1 / 37 |  9 / 23.86 s / 1 / 37 |
| Leaf source edit                                |  2 / 56.77 s / 1 / 36 |  2 / 10.15 s / 1 / 36 |
| Shared setup edit with an injected test failure |  3 / 20.95 s / 1 / 99 |  9 / 18.23 s / 1 / 71 |
| Retry with failure left in place                |  2 / 22.10 s / 1 / 68 |   1 / 7.38 s / 1 / 69 |
| Retry after removing the injected failure       |  1 / 11.75 s / 1 / 38 |  1 / 12.13 s / 1 / 38 |
| Rebase with identical inputs and runtime        |   0 / 0.78 s / 0 / 35 |   0 / 0.53 s / 0 / 35 |

Two Engine UI files failed during the shared edit. One passed on the first retry. Only the file containing the injected failure ran after the repair. The full 51-file Engine UI run was stopped after 363 seconds without a completed file in the output. The Engine UI comparison uses the three-file sample, which passed 17 tests through the existing runner. Floor Plan AI's existing hook command passed all 48 tests.

The rebase trial rewrote a commit onto an independent base and verified that both trees were identical. The adapter reused all three Engine UI passes and all nine Floor Plan AI passes.

## Reading saved coverage

The Engine UI snapshot was an LCOV artifact from its native Vitest run on a clean source revision. A file query returned 6 uncovered lines, 13 branches, and 4 functions. A temporary edit to the same source returned one stale file and no gap counts. Both queries launched zero tests.

```sh
bunx bun-affected coverage src/components/TrackRating.tsx \
  --lcov .state/bun-affected-adoption/coverage/lcov.info \
  --revision "$(git rev-parse HEAD)"
```

Use the revision that actually produced the report. A report remains usable after a rebase when its covered source still matches.
