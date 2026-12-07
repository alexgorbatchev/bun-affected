import { afterEach, describe, expect, test } from "bun:test";
import { getEncoding } from "js-tiktoken";
import { ok } from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readBunResults } from "../runBunBatch";
import { fixture_linkedProject } from "./fixtures";
import { createFixtureRepo, removeFixtureRepos, runCli } from "./helpers";

afterEach(removeFixtureRepos);

test("does not trust a partial runner report with an invalid XML tail", () => {
  const partial = '<testsuites><testsuite file="a.test.ts" tests="1" failures="0" skipped="0"/>';
  expect(readBunResults(partial, "/project")).toEqual([]);
});

function lines(text: string): string[] {
  return text.split("\n").filter(Boolean);
}

describe("bun-affected list", () => {
  test("prints a count by default and lists exact IDs on request", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/lazy.ts", 'export const lazy = (): string => "changed";\n');

    const run = runCli(repo.root, ["list", "--mode", "imports"]);
    expect(run.exitCode).toBe(0);
    expect(lines(run.stdout)).toEqual(["selected 1/7"]);
    expect(run.stderr).toBe("");
    expect(lines(runCli(repo.root, ["list", "--mode", "imports", "--ids"]).stdout)).toEqual([
      "selected 1/7",
      "tests/dynamic.test.ts",
    ]);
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
      version: 1,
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
    expect(lines(run.stdout)).toEqual(["selected 0/7; no work"]);
  });

  test("runs the selected files with bun test and passes the arguments after -- on", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/unrelated.ts", "export const unrelated = 1; // changed\n");

    const run = runCli(repo.root, ["run", "--mode", "imports", "--", "--timeout", "20000"]);

    expect(run.exitCode).toBe(0);
    expect(lines(run.stdout)).toEqual(["selected 1/7; passed 1; failed 0; remaining 0"]);
    expect(run.stderr).toBe("");
    const details = JSON.parse(runCli(repo.root, ["details"]).stdout);
    expect(details.results).toEqual([{ id: "tests/unrelated.test.ts", outcome: "passed" }]);
    expect(runCli(repo.root, ["details", details.id, "--logs"]).stdout).toContain(" 1 pass");
  });

  test("exits with the code of the tests when one fails", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/unrelated.ts", "export const unrelated = 2;\n");

    const run = runCli(repo.root, ["run", "--mode", "imports"]);

    expect(run.exitCode).toBe(1);
  });
});

describe("bun-affected map build", () => {
  test("keeps the map of the commit and prints one line of counts", () => {
    const repo = createFixtureRepo(fixture_linkedProject);

    const run = runCli(repo.root, ["map", "build", "--jobs", "2"]);

    expect(run.exitCode).toBe(0);
    expect(lines(run.stdout)).toEqual([
      `map ${repo.head().slice(0, 7)}: 7 test files, 6 sources, 2 failed, 0 unsteady`,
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

test("caps default output with fixed o200k_base token budgets across run outcomes", () => {
  const tokenizer = getEncoding("o200k_base");
  const files = Object.fromEntries(
    Array.from({ length: 60 }, (_, index) => [
      `case-${index}-with-a-long-descriptive-file-name.test.ts`,
      'import { test } from "bun:test"; test("baseline", () => {});',
    ]),
  );
  const repo = createFixtureRepo({ ...files, "package.json": "{}" });
  const noWork = runCli(repo.root, ["run"]);
  const [first] = Object.keys(files);
  ok(first);
  repo.write(first, 'import { test } from "bun:test"; test("updated", () => {});');
  const one = runCli(repo.root, ["run"]);
  repo.write("package.json", '{"private":true}');
  const fallback = runCli(repo.root, ["list"]);
  repo.write(first, 'import { test } from "bun:test"; test.skip("deferred", () => {});');
  const partial = runCli(repo.root, ["run"]);
  for (const path of Object.keys(files)) {
    repo.write(
      path,
      'import { test } from "bun:test"; test("fails", () => { throw new Error("verbose runner failure"); });',
    );
  }
  const failures = runCli(repo.root, ["run"]);
  const scenarios = [
    { run: noWork, exitCode: 0, budget: 10, fragment: "no work" },
    { run: one, exitCode: 0, budget: 27, fragment: "passed 1" },
    { run: fallback, exitCode: 0, budget: 18, fragment: "suite fallback" },
    { run: partial, exitCode: 2, budget: 29, fragment: "remaining 1" },
    { run: failures, exitCode: 1, budget: 65, fragment: "+58)" },
  ];
  for (const { run, exitCode, budget, fragment } of scenarios) {
    expect(run.exitCode).toBe(exitCode);
    expect(run.stdout).toContain(fragment);
    expect(run.stderr).toBe("");
    expect(tokenizer.encode(run.stdout + run.stderr).length).toBeLessThanOrEqual(budget);
  }
  const detail = JSON.parse(runCli(repo.root, ["details"]).stdout);
  expect(detail.results).toHaveLength(60);
  expect(runCli(repo.root, ["details", "--logs"]).stdout).toContain("verbose runner failure");
}, 30_000);
