import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fixture_linkedProject } from "./fixtures";
import { createFixtureRepo, removeFixtureRepos, runCli } from "./helpers";

afterEach(removeFixtureRepos);

function lines(text: string): string[] {
  return text.split("\n").filter(Boolean);
}

describe("bun-affected list", () => {
  test("prints one selected file per line on stdout and the summary on stderr", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/lazy.ts", 'export const lazy = (): string => "changed";\n');

    const run = runCli(repo.root, ["list", "--mode", "imports"]);

    expect(run.exitCode).toBe(0);
    expect(lines(run.stdout)).toEqual(["tests/dynamic.test.ts"]);
    expect(lines(run.stderr).length).toBe(1);
  });

  test("with --json prints every file with its reasons, the base and the fallbacks", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    const fork = repo.head();
    repo.write("src/leaf.ts", 'export const leaf = (): string => "changed";\n');

    const run = runCli(repo.root, ["list", "--json", "--mode", "imports", "--base", "origin/main"]);

    expect(JSON.parse(run.stdout)).toEqual({
      mode: "imports",
      base: "origin/main",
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
    expect(lines(run.stdout)).toEqual(["No test file is affected by this change; nothing to run."]);
  });

  test("runs the selected files with bun test and passes the arguments after -- on", () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/unrelated.ts", "export const unrelated = 1; // changed\n");

    const run = runCli(repo.root, ["run", "--mode", "imports", "--", "--timeout", "20000"]);

    expect(run.exitCode).toBe(0);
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
  test("keeps the map of the commit under the map folder and prints what it holds", () => {
    const repo = createFixtureRepo(fixture_linkedProject);

    const run = runCli(repo.root, ["map", "build", "--jobs", "2"]);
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
