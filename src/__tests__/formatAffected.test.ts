import { afterEach, describe, expect, test } from "bun:test";
import { describeAffected, formatFiles, toJson } from "../formatAffected";
import { bunTestArgs, runAffected } from "../runAffected";
import type { IAffectedResult } from "../types";
import { fixture_linkedProject } from "./fixtures";
import { createFixtureRepo, removeFixtureRepos } from "./helpers";

afterEach(removeFixtureRepos);

const SELECTION: IAffectedResult = {
  mode: "hot",
  base: "origin/main",
  comparedWith: "0123456789abcdef0123",
  changed: ["src/a.ts", "src/b.ts"],
  total: 10,
  files: [
    { file: "tests/a.test.ts", because: ["src/a.ts:1-2", "src/a.ts:5", "src/b.ts:7", "src/b.ts:9"] },
    { file: "tests/b.test.ts", because: [] },
  ],
  everything: [],
  deleted: [],
  map: { revision: "fedcba9876543210fedc", builtAt: "2026-01-01T00:00:00.000Z" },
  fallbacks: [{ kind: "path", name: "src/b.ts", why: "not a script" }],
};

describe("describing a selection", () => {
  test("says what it compared with, how many paths changed and how many files were chosen", () => {
    expect(describeAffected(SELECTION)).toBe(
      "bun-affected against the map of fedcba987654: 2 changed paths select 2 of 10 test files; 1 judged by imports, not lines",
    );
  });

  test("names the base when no map was used, and no base when there is none", () => {
    const imports: IAffectedResult = { ...SELECTION, map: null, fallbacks: [], changed: ["src/a.ts"] };

    expect(describeAffected(imports)).toBe(
      "bun-affected against origin/main (0123456789ab): 1 changed path selects 2 of 10 test files",
    );
    expect(describeAffected({ ...imports, base: null })).toBe(
      "bun-affected against no base (0123456789ab): 1 changed path selects 2 of 10 test files",
    );
  });

  test("names the paths that select every test", () => {
    const everything: IAffectedResult = {
      ...SELECTION,
      everything: [
        { path: "package.json", what: "dependencies" },
        { path: "bun.lock", what: "dependencies" },
        { path: "tsconfig.json", what: "compiler settings" },
        { path: "bunfig.toml", what: "settings" },
      ],
    };

    expect(describeAffected(everything)).toBe(
      "bun-affected against the map of fedcba987654: 2 changed paths, among them package.json (dependencies), bun.lock (dependencies), tsconfig.json (compiler settings), so every one of the 10 test files runs",
    );
  });

  test("lists the files, with up to three reasons each when asked", () => {
    expect(formatFiles(SELECTION, false)).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
    expect(formatFiles(SELECTION, true)).toEqual([
      "tests/a.test.ts\tsrc/a.ts:1-2, src/a.ts:5, src/b.ts:7 and 1 more",
      "tests/b.test.ts",
    ]);
  });

  test("prints a file that every change selects with the paths that did it as its reasons", () => {
    const everything: IAffectedResult = {
      ...SELECTION,
      files: [{ file: "tests/a.test.ts", because: [] }],
      everything: [{ path: "package.json", what: "dependencies" }],
    };

    expect(JSON.parse(toJson(everything)).files).toEqual([
      { file: "tests/a.test.ts", reasons: ["package.json (dependencies)"] },
    ]);
  });
});

describe("running the selection", () => {
  test("hands bun test the arguments and then the selected files by explicit path", () => {
    expect(bunTestArgs(SELECTION, ["--timeout", "5"])).toEqual([
      "test",
      "--timeout",
      "5",
      "./tests/a.test.ts",
      "./tests/b.test.ts",
    ]);
    expect(bunTestArgs(SELECTION)).toEqual(["test", "./tests/a.test.ts", "./tests/b.test.ts"]);
  });

  test("runs nothing when no test file is selected", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);

    const run = await runAffected({ root: repo.root, mode: "imports" });

    expect(run.exitCode).toBeUndefined();
    expect(run.result.files).toEqual([]);
  });

  test("returns the exit code of bun test for the files it selected", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/unrelated.ts", "export const unrelated = 1; // changed\n");
    const passing = await runAffected({ root: repo.root, mode: "imports", isQuiet: true });
    repo.write("src/unrelated.ts", "export const unrelated = 2;\n");

    const failing = await runAffected({ root: repo.root, mode: "imports", isQuiet: true });

    expect([passing.exitCode, failing.exitCode]).toEqual([0, 1]);
    expect(failing.result.files.map(({ file }) => file)).toEqual(["tests/unrelated.test.ts"]);
  });
});
