`bun-affected` picks the test files a change affects in a Bun and TypeScript project, so a pull request runs a handful of test files instead of the whole suite. It is for teams whose import graph is too connected for import-based selection to help.

# What It Does

- **Selects by lines.** Compares a change against a per-test line-coverage map and selects the test files that ran the lines the change touches.
- **Falls back to imports.** Follows static imports, re-exports, `require`, literal dynamic imports and strings that name files, for everything the map cannot judge.
- **Sees files read by path.** A test that reads an HTML or CSS file by path is selected when that file changes.
- **Diffs from the merge base.** Counts committed, uncommitted and untracked files, and treats a deleted module as a change.
- **Selects everything when it must.** `package.json`, the lockfile, `tsconfig*.json`, test helpers you list and the configuration file select every test file.
- **Explains itself.** Every selected file carries the reason it was chosen.

# How It Works

- `bun-affected map build` runs every test file on its own with coverage and stores which test ran which line of which source.
- `bun-affected list` and `bun-affected run` find what changed, look up the map of the nearest commit that has one, and work out which test files ran the changed lines.
- Changes the map cannot judge, such as a new file or an HTML file, are matched against each test file's imports and the files it names.
- `bun-affected run` hands the selected files to `bun test`.

# How it Really Works

- A map is one gzipped JSON file per commit in `.cache/bun-affected/<commit>.json.gz`. The newest 12 are kept.
- A selection reads the map of the nearest ancestor of `HEAD` that has one (up to 400 commits back) and diffs the working tree against that commit, so an older map selects more files and never fewer.
- Each changed block of code is widened to the function or block it sits in, found by indentation. A change to a comment, a type, or a function nothing called yet selects no test. Every source is read with the TypeScript parser, which runs in a process of its own for the length of a selection and parses each file once, for the import graph and for judging its lines alike.
- A change that runs when a module loads (a top-level statement, a removed export, an import added for its effects) selects every test file that loaded the module.
- Test files that run different lines on a second run, test files that fail while the map is built, test files that load no source file, and test files that start processes are left to the import graph. `list --json` names them under `fallbacks`.
- A test file that lists a folder and reads its own location runs for any change under its top-level folder.
- A map build runs each test file once, and a second time when the first run took 20 seconds or less. It needs a clean checkout and fails on uncommitted changes. With `--commit` for an older commit, it runs in a temporary checkout that shares the installed packages and is removed afterwards.
- `list` prints a selection count. `run` prints the result counts and saves the runner log. Use `list --ids` for selected IDs, `list --json` for machine-readable selection evidence, and `details` for exact outcomes or logs.
- Without a map, or with `--mode imports`, the change is compared with the merge base of the base ref and `HEAD`, not with the base ref itself, so commits that landed on the base after the branch forked are not counted.
- `run` exits 0 for completion or no work, 1 on a reported failure, and 2 when work remains without a reported failure.

# Installation

`bun-affected` installs from GitHub and runs its TypeScript source through Bun, so there is no build step. Bun 1.4 or newer is required.

```bash
bun add -d github:alexgorbatchev/bun-affected
```

Pin a commit for a reproducible install:

```bash
bun add -d github:alexgorbatchev/bun-affected#<commit>
```

# Quick Start

```bash
# Build the map of HEAD once, on a clean checkout
bunx bun-affected map build

# List the test files the current change affects
bunx bun-affected list --ids

# Run only those test files
bunx bun-affected run -- --timeout 30000

# Retrieve the last run's exact outcomes or full runner log
bunx bun-affected details
bunx bun-affected details --logs
```

A successful run prints one line.

```text
selected 2/120; passed 2; failed 0; remaining 0
```

`list --why` adds reasons to each file. `list --json` emits the full selection as compact, versioned JSON.

# Comparison With `bun test --changed`

`bun test --changed` follows import records, so it selects the test files that import a changed file. `bun-affected` adds what import records cannot show:

- A test file that reads a file by path (an HTML or CSS file, a fixture) is selected when that file changes. Bun does not follow strings that name files.
- A change to `package.json`, the lockfile or a configured helper selects every test file.
- The coverage map narrows a change to the lines it touches, so a change to a module that a hundred test files import selects the few that ran the changed function.
- `list` prints the selection, with `--json` for the reason behind each file, so a CI system can ship the list to another machine.
- The diff starts at the merge base of the base ref, so commits that landed on the base after the branch forked are not counted.

# Configuration

Put the configuration in `bun-affected.config.ts` at the project root, or under a `bun-affected` key in `package.json`. The file wins when both exist. Every key is optional.

```ts
import { defineConfig } from "bun-affected";

export default defineConfig({
  tests: ["src/**/*.test.ts"],
  sourceRoots: ["src", "templates"],
  everything: [
    { match: ["package.json", "bun.lock", "tsconfig*.json"], reason: "dependencies or compiler settings" },
    { match: "src/__tests__/**", reason: "a test helper or fixture", scriptsByLines: true },
  ],
  mapDir: ".cache/bun-affected",
  base: "origin/main",
  map: { keep: 12, ancestors: 400, runTwiceSeconds: 20, maxRunSeconds: 1800, timeoutMs: 30000 },
});
```

| Key | Default | Description |
| :--- | :--- | :--- |
| `tests` | `**/*.{test,spec}.*` and `**/*_{test,spec}.*` for script extensions | Glob or list of globs for test files, relative to the project root. `node_modules` and dot folders are skipped. |
| `sourceRoots` | `["."]` | Folders a string that names a file, such as `"mail/welcome.html"`, is resolved against. Strings that start with `.` resolve next to the file that holds them. |
| `everything` | `package.json`, `bun.lock`, `bun.lockb`, `bunfig.toml`, `tsconfig*.json` | Rules whose matches select every test file. Setting it replaces the defaults, so list those you still want. The configuration file itself always selects everything. |
| `mapDir` | `.cache/bun-affected` | Where maps are kept. Add it to `.gitignore`. |
| `base` | `origin/main`, then `origin/master` | The ref a change is compared with. A ref you set must exist. |
| `map.keep` | `12` | Maps kept, newest first. |
| `map.ancestors` | `400` | Commits before `HEAD` searched for a map. |
| `map.runTwiceSeconds` | `20` | Test files that finish within this many seconds run twice during a map build, and count only when both runs ran the same lines. |
| `map.maxRunSeconds` | `1800` | A run of a test file is ended after this many seconds during a map build. The file counts as failed and is left to the import graph. |
| `map.timeoutMs` | `30000` | Per-test timeout of the runs that build the map. |

An `everything` rule has these keys:

| Key | Description |
| :--- | :--- |
| `match` | A glob, a regular expression, or a list of them. A glob that starts with `!` excludes. |
| `reason` | What the matched paths are, as the selection reports it. |
| `scriptsByLines` | With a map, a matching script is judged by the lines it changed like any source. A match that is not a script still selects everything. |
| `otherReason` | The reason reported for a match that is not a script when `scriptsByLines` is set. |

# Options & Flags

`bun-affected map build`

| Flag | Short | Default | Description |
| :--- | :--- | :--- | :--- |
| `--commit <sha>` | | `HEAD` | Commit to build the map of. A commit other than `HEAD` is built in a temporary checkout. |
| `--jobs <n>` | | CPU count | Test files that run at once. |
| `--json` | | `false` | Print the result as JSON instead of one line of counts. |

`bun-affected list`

| Flag | Short | Default | Description |
| :--- | :--- | :--- | :--- |
| `--base <ref>` | | configured base | Ref a change is compared with. |
| `--ids` | | `false` | Print the selected file IDs. |
| `--why` | | `false` | Add up to three reasons to each file, on its line. |
| `--json` | | `false` | Print JSON for programs: every file with its reasons, the map used and the fallbacks. |
| `--mode <hot\|imports>` | | `hot` | `hot` judges by lines when a map exists. `imports` follows imports only. |

`bun-affected run [--base <ref>] [--mode <hot|imports>] [-- <bun test args>]`

Takes the same `--base` and `--mode` as `list`. Arguments after `--` go to `bun test` before the selected files. The summary counts files. Exit code `0` means completion or no work, `1` means a failure, and `2` means incomplete work without a reported failure.

`bun-affected details [id] [--logs]` reads the saved run without executing tests. It defaults to the latest finished invocation. The JSON report includes the run ID, selection reasons, and individual outcomes. Use `--logs` for the original runner output. Reports and logs are stored in Git's checkout metadata directory under `bun-affected/runs`.

## Inspecting existing coverage

Use `bun-affected coverage src/view.ts` to inspect the nearest saved Bun coverage map. Pass `--symbol render` to limit the query to a named JavaScript or TypeScript declaration, or use `bun-affected coverage --diff origin/main` to inspect the current lines added or modified since the merge base.

Pass `--lcov coverage/lcov.info --revision <commit>` to read a standard LCOV report. Use the commit of the clean checkout that produced the report. For a saved Bun map, `--revision` selects a particular map. In both cases, a source is current when its contents match the recorded source, including after landing or rebasing.

The default output counts gaps and sources by coverage status. Add `--json` for source status, uncovered lines, branch and function records where available, and test attribution where the artifact contains it. A missing file record or an empty query range is unobserved. A source that differs from the recorded version is stale. LCOV without a revision is unverified.

Queries only read artifacts. To refresh a Bun map, run `bun-affected map build` from a clean checkout. To refresh LCOV, run the project's ordinary coverage command and retain the revision it covered. Use `queryCoverage` for the same operation from TypeScript.

# Library

The same operations are exported for runners that ship the list to another machine.

```ts
import { buildStoredMap, loadConfig, selectAffected } from "bun-affected";

const result = await selectAffected({ root: process.cwd(), base: "origin/main" });
console.log(result.files.map(({ file }) => file));
```

`selectAffected` returns the selected files with their reasons, the map used, the paths and test files left to the import graph, and the commit the change was compared with. `buildStoredMap` builds and keeps a map. `runAffected` selects and runs `bun test`.

## Runner adapters

Use `planAdapterRun({ root, adapter })` to preview the tests that need to run. Use `runAdapterTests({ root, adapter })` to execute the selected IDs in a batch and record passing results. These APIs use input fingerprints and require no coverage map, LCOV export, or extra test run.

Use `includeTest` to limit a directed run. Set `shouldRerun: true` when that scope must execute even if its current inputs have a saved pass. A successful retry follows the usual rules for recording results.

For Bun, pass `createBunAdapter({ root })` as the adapter. It reads the project's `bunfig.toml`, uses file-level IDs, and runs the selected files in one isolated Bun test invocation. A file with a failed or skipped test remains eligible for retry. Declare extra setup inputs with `sharedFiles` and Git-visible runtime inputs with `boundaries` or `testBoundaries(file)`. Set `tests` to narrow file discovery. Set `config` to run them with another Bun configuration file, for example one without the project's `preload`; a separate adapter can then cover tests that need a different setup.

For Playwright, pass `createPlaywrightAdapter({ root })`. The adapter uses the consumer's Node.js by default and installed `@playwright/test` with support for `--test-list`. It preserves Playwright projects and config, discovers cases through a reporter, and runs the selected cases together. The ID includes project, file, nested suite titles, and case title. Supply `config` for a nondefault config location, `sharedFiles` for generated or ignored inputs, and `boundaries` or `projectBoundaries` for Git-visible app, server, and fixture inputs that tests access at runtime. Use `testBoundaries` to declare a tighter runtime scope for individual cases. Set `discoveryEnv` for config that needs a placeholder server address while listing tests and `reporters` to retain native reporters alongside the adapter report.

For Vitest, pass `createVitestAdapter({ root })` with Vitest 4. Playwright and Vitest also accept `runtime: "bun"`. The adapter runs one batch through Vitest's native runner and uses a file-level ID within each project, browser instance, and pool. Vitest keeps control of browser providers, setup, and reporters. Set `config` to use a separate browser configuration, `sharedFiles` for generated or ignored inputs, and `boundaries` or `projectBoundaries` for inputs accessed through aliases or at runtime. Unresolved inputs keep the affected specifications eligible to run.

For Storybook, pass `createStorybookAdapter({ root, url })` with a dev-server URL from the current checkout. The URL may be an async function that starts or retrieves a managed server. The adapter uses the consumer's `@alexgorbatchev/storybook-test-runner-bun` and its normal test-runner config, including tags, hooks, and browser launch settings. Pass `tags` to override the configured tag filters. It reads Storybook's index, runs the selected story IDs in one batch, and reports each result. With export names in the index, it can separate stories in the same module when their imports and definitions are independently identifiable. Shared preview and decorator changes reach their dependents. Supply `sharedFiles` for generated inputs and `boundaries` for custom resolution or runtime inputs. Unresolved inputs and nonlocal servers keep affected stories eligible to run.

An adapter discovers stable IDs and their project-relative input files, declares shared configuration and runtime inputs, and reports individual outcomes from its run. Git-visible glob boundaries include tracked files and nonignored additions. A test with an open dependency needs a boundary that includes every possible runtime input. A test that boots the whole application may need the whole app as its boundary. Unresolved tests remain eligible on every run.

Use `includeTest` to restrict discovery to an explicit request. In a staged copy without Git metadata, supply `visibleFiles` with the same tracked and nonignored file list. A custom `runCommand` receives the runner command, working directory, environment, abort signal, and whether it is discovering or executing. Use it to supervise the runner, start an external server for execution, or retain native output. Set `runtimeEnv` to the environment keys that can affect outcomes and `runtimeIdentity` to a stable identifier for any consumer-managed setup.

Use `selectBatch` to choose a bounded round from the planned IDs. Each planned entry includes its available previous duration. The result reports how many selected tests remain, with individual outcomes and runner diagnostics. An interrupted round records only passes the runner can confirm.

Storybook can retain completed passes during an interrupted batch when the installed runner supports the per-story result callback. Keep the Storybook server and discovery available through revalidation. If you supply a process supervisor, return `wasSignalled: true` when it stops the execution process on abort.

Passing results are reusable across worktrees, commits, and rebases when the input contents and runtime match. The adapter cache keeps eight recent input versions per test, so verifying one branch can leave matching passes available on another. Keep the default `.cache/bun-affected/passes.sqlite` state file out of Git. The run result uses exit code `0` for completion, `1` for a reported failure, and `2` for incomplete work.

See the [browser adoption report](docs/browser-adoption.md) for setup and measured runs in Engine UI and Floor Plan AI.

# Map Freshness

A map never has to be current for a selection to be sound, because a change is read against the commit the map was built from. An older map selects more files. Rebuild it when selections grow on changes that have nothing to do with yours: on a schedule, or in CI after the main branch is green.

```bash
bunx bun-affected map build
```

Keep `mapDir` between CI runs with a cache keyed by the main branch commit.

# Limits

- Selection is by line, not by function or by value. A change to a constant that many tests read selects every test that ran its line.
- A map build costs one run of every test file, and two for the short ones.
- Coverage sees one process, so test files that start processes are chosen by imports.
- Blocks are found by indentation, so code that a formatter has not laid out consistently is judged more widely than it needs to be.
- A change in the order modules load in, such as an import that closes a cycle, is not in the reach of a line-based selection.

# License

MIT License (c) 2026 Alex Gorbatchev. See [LICENSE](LICENSE).
