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
- `list` prints one summary line and then the file names on stdout, nothing on stderr. `run` prints the summary line, never the file list, and then `bun test` takes over. `--json` is printed only when asked for.
- Without a map, or with `--mode imports`, the change is compared with the merge base of the base ref and `HEAD`, not with the base ref itself, so commits that landed on the base after the branch forked are not counted.
- Exit codes: `run` exits with the exit code of `bun test`, or 0 when nothing is selected. Any other failure exits 1 with a message on stderr.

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
bunx bun-affected list

# Run only those test files
bunx bun-affected run -- --timeout 30000
```

Sample Output:

```
2 of 120 test files, base origin/main@9e1b4c2, map 0f3a9c5, 0 by imports
tests/parse.test.ts
tests/format.test.ts
```

The first line gives the count, the base, the map and how many were judged by imports. `list --why` adds up to three reasons to each file, on its line, and `list --json` prints everything for programs (never the default):

```json
{
  "mode": "hot",
  "base": "origin/main",
  "comparedWith": "0f3a9c52d1e84b7a66c0e5d2b8a4f1937c6d0e2b",
  "map": { "revision": "0f3a9c52d1e84b7a66c0e5d2b8a4f1937c6d0e2b", "builtAt": "2026-12-02T05:58:00.000Z" },
  "changed": ["src/format.ts"],
  "total": 120,
  "selected": 1,
  "everything": [],
  "deleted": [],
  "fallbacks": [],
  "files": [{ "file": "tests/format.test.ts", "reasons": ["src/format.ts:12-18"] }]
}
```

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
  map: { keep: 12, ancestors: 400, runTwiceSeconds: 20, timeoutMs: 30000 },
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
| `map.timeoutMs` | `30000` | Per-test timeout of the runs that build the map. |

An `everything` rule has these keys:

| Key | Description |
| :--- | :--- |
| `match` | A glob, a regular expression, or a list of them. A glob that starts with `!` excludes. |
| `reason` | What the matched paths are, as the selection reports it. |
| `scriptsByLines` | With a map, a matching script is judged by the lines it changed like any source. A match that is not a script still selects everything. |
| `otherReason` | The reason reported for a match that is not a script when `scriptsByLines` is set. |

# Browser and other test runners

Use a separate configuration for a suite whose tests run outside Bun, such as Playwright, Storybook or native browser tests. The adapter runs the files and writes a source-mapped LCOV report for each file while building the map. Collect coverage from the browser and any application process whose behavior the tests verify. Keep each suite's maps in its own directory.

```ts
import { DEFAULT_EVERYTHING, defineConfig } from "bun-affected";

export default defineConfig({
  tests: ["e2e/**/*.test.ts"],
  mapDir: ".cache/bun-affected-e2e",
  everything: [
    ...DEFAULT_EVERYTHING,
    { match: ["playwright.config.ts", "e2e/setup/**"], reason: "browser test setup" },
  ],
  runner: {
    run: ["bun", "scripts/run-browser-tests.ts"],
    coverage: ["bun", "scripts/record-browser-coverage.ts"],
  },
});
```

```bash
bunx bun-affected map build --config e2e.affected.config.ts --jobs 2
bunx bun-affected list --config e2e.affected.config.ts --why
bunx bun-affected run --config e2e.affected.config.ts -- --workers 2
```

Both commands run from the project root without a shell. `run` receives the arguments after `--` followed by the selected `./`-prefixed paths. `coverage` receives one `./`-prefixed path and writes the report to `BUN_AFFECTED_LCOV`. It receives the configured per-test limit in milliseconds through `BUN_AFFECTED_TEST_TIMEOUT_MS`. Adapters pass that limit to their runner and return its exit code. Use literal file selection in the adapter if its runner interprets file arguments as patterns. LCOV source paths must be absolute paths under the project root or paths relative to it, with line numbers mapped back to the original source. Keep tests and runner infrastructure out of the report unless they are application sources.

When imports cannot prove what a test sees at runtime, selection errs on the side of running it. A missing map or a changed source the map cannot judge selects the external suite. A file that failed, produced no usable report or gave inconsistent coverage stays eligible for source changes even when other files have coverage. Start with `list --why` before enabling selection in a gate.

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
| `--why` | | `false` | Add up to three reasons to each file, on its line. |
| `--json` | | `false` | Print JSON for programs: every file with its reasons, the map used and the fallbacks. |
| `--mode <hot\|imports>` | | `hot` | `hot` judges by lines when a map exists. `imports` follows imports only. |

`bun-affected run [--base <ref>] [--mode <hot|imports>] [-- <bun test args>]`

Takes the same `--base` and `--mode` as `list`. All commands accept `--config <file>` for a separate suite. Everything after `--` goes to the configured runner (Bun by default) before the selected files. When no test file is selected, it prints `No test file is affected by this change; nothing to run.` and exits 0.

# Library

The same operations are exported for runners that ship the list to another machine.

```ts
import { buildStoredMap, loadConfig, selectAffected } from "bun-affected";

const result = await selectAffected({ root: process.cwd(), base: "origin/main" });
console.log(result.files.map(({ file }) => file));
```

`selectAffected` returns the selected files with their reasons, the map used, the paths and test files left to the import graph, and the commit the change was compared with. `buildStoredMap` builds and keeps a map. `runAffected` selects and runs `bun test`.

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
