import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../loadConfig";
import { runAffected } from "../runAffected";
import { fixture_linkedProject } from "./fixtures";
import { createFixtureRepo, removeFixtureRepos, runCli } from "./helpers";

afterEach(removeFixtureRepos);

function lines(text: string): string[] {
  return text.split("\n").filter(Boolean);
}

describe("bun-affected list", () => {
  test("prints one summary line and then one selected file per line, without reasons", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/lazy.ts", 'export const lazy = (): string => "changed";\n');

    const run = runCli(repo.root, ["list", "--mode", "imports"]);

    expect(run.exitCode).toBe(0);
    expect(lines(run.stdout)).toEqual([
      `1 of 7 test files, base origin/main@${repo.head().slice(0, 7)}, map none, 1 by imports`,
      "tests/dynamic.test.ts",
    ]);
    expect(run.stderr).toBe("");
  });

  test("with --why adds up to three reasons to the line of each file", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/util.ts", "export const double = (value: number): number => value + value;\n");
    repo.write("src/leaf.ts", 'export const leaf = (): string => "changed";\n');

    const run = runCli(repo.root, ["list", "--mode", "imports", "--why"]);

    expect(lines(run.stdout).slice(1)).toEqual([
      "tests/double.test.ts (src/util.ts)",
      "tests/reexport.test.ts (src/leaf.ts)",
      "tests/triple.test.ts (src/util.ts)",
    ]);
  });

  test("with --json prints every file with its reasons, the base and the fallbacks", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    const fork = repo.head();
    repo.write("src/leaf.ts", 'export const leaf = (): string => "changed";\n');

    const run = runCli(repo.root, ["list", "--json", "--mode", "imports", "--base", "origin/main"]);

    expect(JSON.parse(run.stdout)).toEqual({
      mode: "imports",
      base: "origin/main",
      baseCommit: fork,
      comparedWith: fork,
      map: null,
      changed: ["src/leaf.ts"],
      total: 7,
      selected: 1,
      everything: [],
      deleted: [],
      fallbacks: [],
      files: [{ file: "tests/reexport.test.ts", reasons: ["src/leaf.ts"] }],
    });
  });

  test("a change that selects everything lists every file with the path that did it", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("package.json", '{ "name": "fixture", "type": "module", "dependencies": {} }\n');

    const run = runCli(repo.root, ["list", "--json", "--mode", "imports"]);
    const printed = JSON.parse(run.stdout);

    expect(printed.selected).toBe(7);
    expect(printed.files[0]?.reasons).toEqual(["package.json (dependencies or compiler settings)"]);
  });

  test("a base that does not exist fails with a message on stderr", () => {
    const repo = createFixtureRepo(fixture_linkedProject);

    const run = runCli(repo.root, ["list", "--mode", "imports", "--base", "origin/develop"]);

    expect(run.exitCode).toBe(1);
    expect(lines(run.stderr)).toEqual(["no base to compare with: git has none of origin/develop (pass --base <ref>)"]);
  });
});

describe("bun-affected run", () => {
  test("says so and exits 0 when nothing is selected", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("README.md", "# fixture\n");

    const run = runCli(repo.root, ["run", "--mode", "imports"]);

    expect(run.exitCode).toBe(0);
    expect(lines(run.stdout)).toEqual([
      `0 of 7 test files, base origin/main@${repo.head().slice(0, 7)}, map none, 0 by imports`,
      "No test file is affected by this change; nothing to run.",
    ]);
  });

  test("runs the selected files with bun test and passes the arguments after -- on", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/unrelated.ts", "export const unrelated = 1; // changed\n");

    const run = runCli(repo.root, ["run", "--mode", "imports", "--", "--timeout", "20000"]);

    expect(run.exitCode).toBe(0);
    // The summary line comes first and the file list is never printed; what follows is bun test's own output.
    expect(lines(run.stdout).filter((line) => line.endsWith(".test.ts"))).toEqual([]);
    expect(lines(run.stdout)[0]).toBe(
      `1 of 7 test files, base origin/main@${repo.head().slice(0, 7)}, map none, 1 by imports`,
    );
    expect(lines(run.stderr).filter((line) => line === " 1 pass")).toEqual([" 1 pass"]);
  });

  test("exits with the code of the tests when one fails", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/unrelated.ts", "export const unrelated = 2;\n");

    const run = runCli(repo.root, ["run", "--mode", "imports"]);

    expect(run.exitCode).toBe(1);
  });
});

describe("bun-affected map build", () => {
  test("keeps the map of the commit and prints one line of counts and where it is kept", () => {
    const repo = createFixtureRepo(fixture_linkedProject);

    const run = runCli(repo.root, ["map", "build", "--jobs", "2"]);

    expect(run.exitCode).toBe(0);
    expect(lines(run.stdout)).toEqual([
      `map ${repo.head().slice(0, 7)}: 7 test files, 6 sources, 2 failed, 0 unsteady, kept ${join(repo.root, ".cache/bun-affected", `${repo.head()}.json.gz`)}`,
    ]);
  });

  test("with --json prints the result as JSON", () => {
    const repo = createFixtureRepo(fixture_linkedProject);

    const run = runCli(repo.root, ["map", "build", "--jobs", "2", "--json"]);
    const printed = JSON.parse(run.stdout);

    expect(run.exitCode).toBe(0);
    expect(printed.revision).toBe(repo.head());
    expect(printed.tests).toBe(7);
    expect(printed.sources).toBe(6);
    expect(printed.failed).toEqual(["tests/mail.test.ts", "tests/reads.test.ts"]);
    expect(printed.kept).toBe(join(repo.root, ".cache/bun-affected", `${repo.head()}.json.gz`));
    expect(existsSync(printed.kept)).toBe(true);
  });

  test("refuses a checkout with uncommitted changes", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/lazy.ts", 'export const lazy = (): string => "changed";\n');

    const run = runCli(repo.root, ["map", "build"]);

    expect(run.exitCode).toBe(1);
    expect(lines(run.stderr)).toEqual([
      "a map records what the tests of a commit ran, and this checkout has uncommitted changes: commit or stash them first",
    ]);
  });
});

const BROWSER_CONFIG = "browser.config.ts";
const BROWSER_SOURCE =
  "export function list() {\n  return 'list';\n}\n\nexport function detail() {\n  return 'detail';\n}\n";

function browserRepo() {
  return createFixtureRepo({
    ".gitignore": ".cache/\n",
    [BROWSER_CONFIG]: `export default {
      tests: ["browser/**/*.stories.ts"],
      mapDir: ".cache/browser",
      runner: {
        run: [${JSON.stringify(process.execPath)}, "run-browser.ts"],
        coverage: [${JSON.stringify(process.execPath)}, "record-browser.ts"],
      },
    };`,
    "src/app.ts": BROWSER_SOURCE,
    "browser/list.stories.ts": "export {};\n",
    "browser/detail.stories.ts": "export {};\n",
    "browser/unrecorded.stories.ts": "export {};\n",
    "run-browser.ts":
      "console.log(JSON.stringify(Bun.argv.slice(2))); process.exitCode = Bun.argv.includes('--refuse') ? 9 : 0;",
    "record-browser.ts": `
      const file = Bun.argv[2];
      const report = process.env.BUN_AFFECTED_LCOV;
      if (!report || !file) throw new Error("missing runner arguments");
      if (file.endsWith("unrecorded.stories.ts")) process.exit(1);
      const isList = file.endsWith("list.stories.ts");
      await Bun.write(report, "SF:src/app.ts\\nDA:2," + Number(isList) + "\\nDA:6," + Number(!isList) + "\\nend_of_record\\n");`,
  });
}

test("builds browser coverage with an external runner and runs the affected files, including an unrecorded file", () => {
  const repo = browserRepo();
  const map = runCli(repo.root, ["map", "build", "--config", BROWSER_CONFIG, "--jobs", "2", "--json"]);
  expect(map.exitCode).toBe(0);
  expect(JSON.parse(map.stdout).failed).toEqual(["browser/unrecorded.stories.ts"]);
  repo.write("src/app.ts", BROWSER_SOURCE.replace("return 'list'", "return 'updated list'"));
  const run = runCli(repo.root, ["run", "--config", BROWSER_CONFIG, "--", "--refuse"]);
  expect(run.exitCode).toBe(9);
  expect(lines(run.stdout)[1]).toBe('["--refuse","./browser/list.stories.ts","./browser/unrecorded.stories.ts"]');
});

test("runs the external suite when no coverage map can establish the app impact", async () => {
  const repo = browserRepo();
  repo.write("src/app.ts", BROWSER_SOURCE.replace("return 'list'", "return 'updated list'"));
  const config = await loadConfig(repo.root, {}, BROWSER_CONFIG);
  const run = await runAffected({ root: repo.root, config, isQuiet: true });
  expect(run.exitCode).toBe(0);
  expect(run.result.files.map(({ file }) => file)).toEqual([
    "browser/detail.stories.ts",
    "browser/list.stories.ts",
    "browser/unrecorded.stories.ts",
  ]);
});
