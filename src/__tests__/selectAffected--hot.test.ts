import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { buildStoredMap } from "../buildStoredMap";
import { selectAffected } from "../selectAffected";
import type { IAffectedResult } from "../types";
import { fixture_judgedChanges, fixture_linkedProject, fixture_unjudgedTests } from "./fixtures";
import { createFixtureRepo, removeFixtureRepos, type IFixtureRepo } from "./helpers";

const UNJUDGED_WHY = "it failed, ran other lines in a second run or left no coverage when the map was built";

function filesOf(result: IAffectedResult): string[] {
  return result.files.map(({ file }) => file);
}

describe("selecting by the lines a change touches", () => {
  let repo: IFixtureRepo;
  let mapCommit: string;
  let failed: string[];
  let unsteady: string[];

  beforeAll(async () => {
    repo = createFixtureRepo({ ...fixture_linkedProject, ...fixture_unjudgedTests, ...fixture_judgedChanges });
    mapCommit = repo.head();
    const built = await buildStoredMap({ root: repo.root, jobs: 4 });
    failed = built.failed;
    unsteady = built.unsteady;
  }, 120_000);

  afterEach(() => {
    repo.git("reset", "-q", "--hard", mapCommit);
    repo.git("clean", "-fdq");
  });

  afterAll(removeFixtureRepos);

  test("tests that fail, that run other lines the second time or that load no source leave no line in the map", () => {
    expect(failed).toEqual([
      "tests/broken.test.ts",
      "tests/lists.test.ts",
      "tests/mail.test.ts",
      "tests/reads.test.ts",
    ]);
    expect(unsteady).toEqual(["tests/unsteady.test.ts"]);
  });

  test("a change inside one function selects only the tests that ran it", async () => {
    repo.write(
      "src/util.ts",
      "export function double(value: number): number {\n  return value * 2;\n}\n\nexport function triple(value: number): number {\n  return value * 3 + 0;\n}\n",
    );

    const hot = await selectAffected({ root: repo.root });
    const byImports = await selectAffected({ root: repo.root, mode: "imports" });

    expect(filesOf(hot)).toEqual(["tests/triple.test.ts"]);
    expect(hot.files[0]?.because).toEqual(["src/util.ts:5-6"]);
    expect(filesOf(byImports)).toEqual(["tests/double.test.ts", "tests/triple.test.ts"]);
  });

  test("a change to a comment selects nothing", async () => {
    repo.write("src/util.ts", `// a note\n${fixture_linkedProject["src/util.ts"]}`);

    const result = await selectAffected({ root: repo.root });

    expect(filesOf(result)).toEqual([]);
  });

  test("the map of the nearest ancestor commit is used, and the change is read against that commit", async () => {
    repo.write("src/util.ts", `// a note\n${fixture_linkedProject["src/util.ts"]}`);
    repo.commit("add a note");
    repo.write("src/lazy.ts", 'export const lazy = (): string => "changed";\n');
    const second = repo.commit("change the lazy module");

    const result = await selectAffected({ root: repo.root });

    expect(second).not.toBe(mapCommit);
    expect(result.map?.revision).toBe(mapCommit);
    expect(result.comparedWith).toBe(mapCommit);
    expect(result.changed).toEqual(["src/lazy.ts", "src/util.ts"]);
    expect(filesOf(result)).toEqual(["tests/dynamic.test.ts"]);
  });

  test("a test that starts a process is left to the import graph", async () => {
    repo.write("src/spawned.ts", 'export function spawnedOnly(): string {\n  return "changed";\n}\n');

    const result = await selectAffected({ root: repo.root });

    expect(filesOf(result)).toEqual(["tests/spawns.test.ts"]);
    expect(result.fallbacks.map(({ name, why }) => `${name}: ${why}`)).toEqual([
      `tests/broken.test.ts: ${UNJUDGED_WHY}`,
      `tests/lists.test.ts: ${UNJUDGED_WHY}`,
      `tests/mail.test.ts: ${UNJUDGED_WHY}`,
      `tests/reads.test.ts: ${UNJUDGED_WHY}`,
      "tests/spawns.test.ts: it can run code in another process (tests/spawns.test.ts)",
      `tests/unsteady.test.ts: ${UNJUDGED_WHY}`,
    ]);
  });

  test("a test that ran other lines the second time is left to the import graph", async () => {
    repo.write(
      "src/branchy.ts",
      'export function branch(isSecond: boolean): string {\n  if (isSecond) {\n    return "changed";\n  }\n  return "first";\n}\n',
    );

    const result = await selectAffected({ root: repo.root });

    expect(filesOf(result)).toEqual(["tests/unsteady.test.ts"]);
    expect(result.fallbacks.filter(({ kind }) => kind === "path")).toEqual([
      { kind: "path", name: "src/branchy.ts", why: "no test loaded it when the map was built" },
    ]);
  });

  test("a test that failed while the map was built is left to the import graph", async () => {
    repo.write("src/doomed.ts", 'export function doomed(): string {\n  return "never";\n}\n');

    const result = await selectAffected({ root: repo.root });

    expect(filesOf(result)).toEqual(["tests/broken.test.ts"]);
  });

  test("a deleted module selects the tests that loaded it", async () => {
    repo.remove("src/lazy.ts");

    const result = await selectAffected({ root: repo.root });

    expect(result.deleted).toEqual(["src/lazy.ts"]);
    expect(filesOf(result)).toEqual(["tests/dynamic.test.ts"]);
  });

  test("a change to package.json selects every test", async () => {
    repo.write("package.json", '{ "name": "fixture", "type": "module", "dependencies": {} }\n');

    const result = await selectAffected({ root: repo.root });

    expect(result.files).toHaveLength(result.total);
    expect(result.everything).toEqual([{ path: "package.json", what: "dependencies or compiler settings" }]);
  });

  test("a file the map has no lines of is chosen by imports", async () => {
    repo.write("src/page.html", "<h1>changed</h1>\n");

    const result = await selectAffected({ root: repo.root });

    expect(filesOf(result)).toEqual(["tests/reads.test.ts"]);
    expect(result.fallbacks.filter(({ kind }) => kind === "path")).toEqual([
      { kind: "path", name: "src/page.html", why: "not a script" },
    ]);
  });

  test("a changed test file selects itself, and the test that lists its folder", async () => {
    repo.write(
      "tests/double.test.ts",
      'import { expect, test } from "bun:test";\nimport { double } from "../src/util";\n\ntest("doubles", () => {\n  expect(double(3)).toBe(6);\n});\n',
    );

    const result = await selectAffected({ root: repo.root });

    expect(result.files).toEqual([
      {
        file: "tests/double.test.ts",
        because: ["tests/double.test.ts"],
      },
      {
        file: "tests/lists.test.ts",
        because: ["tests/double.test.ts (the test lists a folder, so a file near it may be its input)"],
      },
    ]);
  });

  test("a changed function kept in a variable selects the tests that ran the lines using it", async () => {
    repo.write("src/kept.ts", fixture_judgedChanges["src/kept.ts"]?.replace("value + 1", "value + 2") ?? "");

    const result = await selectAffected({ root: repo.root });

    expect(filesOf(result)).toEqual(["tests/kept.test.ts"]);
  });

  test("a changed statement of the module selects every test that loaded it", async () => {
    repo.write("src/table.ts", fixture_judgedChanges["src/table.ts"]?.replace("[1, 2, 3]", "[1, 2, 3, 4]") ?? "");

    const result = await selectAffected({ root: repo.root });

    expect(filesOf(result)).toEqual(["tests/table.test.ts"]);
    expect(result.files[0]?.because).toEqual([
      "src/table.ts (a statement of the module (export const table = [1, 2, 3].map((value) => value * 2);))",
    ]);
  });

  test("a module that stops exporting a name selects every test that loaded it", async () => {
    repo.write("src/table.ts", "export const table = [1, 2, 3].map((value) => value * 2);\n");

    const result = await selectAffected({ root: repo.root });

    expect(filesOf(result)).toEqual(["tests/table.test.ts"]);
    expect(result.files[0]?.because).toEqual(["src/table.ts (it no longer exports tableSize)"]);
  });

  test("a module that now loads another selects the tests that did not load that module", async () => {
    repo.write("src/importer.ts", `import { dep } from "./dep";\n\n${fixture_judgedChanges["src/importer.ts"]}`);

    const result = await selectAffected({ root: repo.root });

    expect(filesOf(result)).toEqual(["tests/importer.test.ts"]);
    expect(result.files[0]?.because).toEqual([
      "src/importer.ts (it now loads src/dep.ts, which this test did not load)",
    ]);
  });

  test("a test that lists the folder it is in runs for any change under its top folder", async () => {
    repo.write("tests/data.txt", "input\n");

    const result = await selectAffected({ root: repo.root });

    expect(result.files).toEqual([
      {
        file: "tests/lists.test.ts",
        because: ["tests/data.txt (the test lists a folder, so a file near it may be its input)"],
      },
    ]);
  });
});

describe("selecting without a map", () => {
  afterEach(removeFixtureRepos);

  test("every changed path is chosen by imports and the result says there is no map", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/lazy.ts", 'export const lazy = (): string => "changed";\n');

    const result = await selectAffected({ root: repo.root });

    expect(result.map).toBeNull();
    expect(filesOf(result)).toEqual(["tests/dynamic.test.ts"]);
    expect(result.fallbacks).toEqual([
      {
        kind: "path",
        name: "src/lazy.ts",
        why: "no coverage map for this commit or one before it (bun-affected map build makes one)",
      },
    ]);
  });
});
