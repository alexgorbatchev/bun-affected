import { afterEach, describe, expect, test } from "bun:test";
import { loadConfig } from "../loadConfig";
import { NoMergeBaseError } from "../NoMergeBaseError";
import { selectAffected } from "../selectAffected";
import type { IAffectedResult } from "../types";
import { fixture_linkedProject } from "./fixtures";
import { createFixtureRepo, removeFixtureRepos } from "./helpers";

const ALL_TESTS = [
  "tests/double.test.ts",
  "tests/dynamic.test.ts",
  "tests/mail.test.ts",
  "tests/reads.test.ts",
  "tests/reexport.test.ts",
  "tests/triple.test.ts",
  "tests/unrelated.test.ts",
];

function filesOf(result: IAffectedResult): string[] {
  return result.files.map(({ file }) => file);
}

afterEach(removeFixtureRepos);

describe("selecting by imports", () => {
  test("a static import selects every test that loads the module", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/util.ts", "export const double = (value: number): number => value + value;\n");

    const result = await selectAffected({ root: repo.root, mode: "imports" });

    expect(result.changed).toEqual(["src/util.ts"]);
    expect(filesOf(result)).toEqual(["tests/double.test.ts", "tests/triple.test.ts"]);
    expect(result.files[0]?.because).toEqual(["src/util.ts"]);
  });

  test("a re-export chain reaches the test that imports the barrel", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/leaf.ts", 'export const leaf = (): string => "changed";\n');

    const result = await selectAffected({ root: repo.root, mode: "imports" });

    expect(filesOf(result)).toEqual(["tests/reexport.test.ts"]);
  });

  test("a literal dynamic import selects the test that loads the module", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/lazy.ts", 'export const lazy = (): string => "changed";\n');

    const result = await selectAffected({ root: repo.root, mode: "imports" });

    expect(filesOf(result)).toEqual(["tests/dynamic.test.ts"]);
  });

  test("a file read by a path next to the test selects that test", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/page.html", "<h1>changed</h1>\n");

    const result = await selectAffected({ root: repo.root, mode: "imports" });

    expect(filesOf(result)).toEqual(["tests/reads.test.ts"]);
    expect(result.files[0]?.because).toEqual(["src/page.html"]);
  });

  test("a file read by a path from a source root selects its test only when the root is configured", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/mail/welcome.html", "<p>changed</p>\n");

    const without = await selectAffected({ root: repo.root, mode: "imports" });
    const config = await loadConfig(repo.root, { sourceRoots: ["src"] });
    const withRoot = await selectAffected({ root: repo.root, mode: "imports", config });

    expect(filesOf(without)).toEqual([]);
    expect(filesOf(withRoot)).toEqual(["tests/mail.test.ts"]);
  });

  test("a change to package.json selects every test and says why", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("package.json", '{ "name": "fixture", "type": "module", "dependencies": {} }\n');

    const result = await selectAffected({ root: repo.root, mode: "imports" });

    expect(filesOf(result)).toEqual(ALL_TESTS);
    expect(result.everything).toEqual([{ path: "package.json", what: "dependencies or compiler settings" }]);
  });

  test("a deleted module selects the tests that can no longer find it", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.remove("src/lazy.ts");

    const result = await selectAffected({ root: repo.root, mode: "imports" });

    expect(result.deleted).toEqual(["src/lazy.ts"]);
    expect(filesOf(result)).toEqual(["tests/dynamic.test.ts"]);
  });

  test("untracked files count as changed", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/added.ts", "export const added = 1;\n");
    repo.write(
      "tests/fresh.test.ts",
      'import { expect, test } from "bun:test";\nimport { added } from "../src/added";\n\ntest("fresh", () => {\n  expect(added).toBe(1);\n});\n',
    );

    const result = await selectAffected({ root: repo.root, mode: "imports" });

    expect(result.changed).toEqual(["src/added.ts", "tests/fresh.test.ts"]);
    expect(result.files).toEqual([{ file: "tests/fresh.test.ts", because: ["src/added.ts", "tests/fresh.test.ts"] }]);
  });

  test("the diff starts at the merge base, not at the moved tip of the base branch", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    const fork = repo.head();
    repo.git("checkout", "-q", "-b", "feature");
    repo.write("src/leaf.ts", 'export const leaf = (): string => "feature";\n');
    repo.commit("change the leaf on the feature branch");
    repo.git("checkout", "-q", "main");
    repo.write("src/lazy.ts", 'export const lazy = (): string => "landed on main";\n');
    repo.setOriginMain(repo.commit("land a change on main"));
    repo.git("checkout", "-q", "feature");

    const result = await selectAffected({ root: repo.root, mode: "imports" });

    expect(result.comparedWith).toBe(fork);
    expect(result.changed).toEqual(["src/leaf.ts"]);
    expect(filesOf(result)).toEqual(["tests/reexport.test.ts"]);
  });

  test("falls back to origin/master when origin/main does not exist", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.git("update-ref", "refs/remotes/origin/master", repo.head());
    repo.git("update-ref", "-d", "refs/remotes/origin/main");
    repo.write("src/lazy.ts", 'export const lazy = (): string => "changed";\n');

    const result = await selectAffected({ root: repo.root, mode: "imports" });

    expect(result.base).toBe("origin/master");
    expect(filesOf(result)).toEqual(["tests/dynamic.test.ts"]);
  });

  test("a base with no history in common with HEAD is an error", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.git("checkout", "-q", "--orphan", "unrelated");
    repo.write("other.txt", "other\n");
    repo.setOriginMain(repo.commit("a history of its own"));
    repo.git("checkout", "-q", "main");

    const run = selectAffected({ root: repo.root, mode: "imports" });

    await expect(run).rejects.toThrow(
      new Error("git found no merge base of origin/main and HEAD: git merge-base origin/main HEAD exited with 1"),
    );
    const error = await run.catch((caught: Error) => caught);
    expect(error).toBeInstanceOf(NoMergeBaseError);
    expect(error).toHaveProperty("reason", "git merge-base origin/main HEAD exited with 1");
  });

  test("a base that does not exist is an error that names it", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);

    const run = selectAffected({ root: repo.root, mode: "imports", base: "origin/develop" });

    await expect(run).rejects.toThrow("no base to compare with: git has none of origin/develop (pass --base <ref>)");
  });
});
