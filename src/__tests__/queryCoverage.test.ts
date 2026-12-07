import { afterEach, expect, test } from "bun:test";
import { MAP_VERSION } from "../constants";
import { storeMap } from "../coverageMapStore";
import { gitBlob } from "../gitBlob";
import { queryCoverage } from "../queryCoverage";
import { createFixtureRepo, removeFixtureRepos, runCli } from "./helpers";

afterEach(removeFixtureRepos);

const source = ["export function foo() {", "  return 1;", "}", "export function bar() {", "  return 2;", "}", ""].join(
  "\n",
);

const lcov = [
  "TN:sample test",
  "SF:src/demo.ts",
  "DA:2,1",
  "DA:5,0",
  "DA:4,0",
  "BRDA:5,0,3,-",
  "FN:4,bar",
  "FNDA:0,bar",
  "FNL:0,1,3",
  "FNA:0,1,foo",
  "end_of_record",
  "TN:other test",
  "SF:src/demo.ts",
  "DA:2,0",
  "BRDA:5,0,4,1",
  "end_of_record",
].join("\n");

test("reads LCOV lines, branches, function formats and attribution for a file or symbol", async () => {
  const repo = createFixtureRepo({ "src/demo.ts": source, "report.info": lcov });
  const options = { root: repo.root, lcov: "report.info", revision: "HEAD" };
  const file = "src/demo.ts";
  const entire = await queryCoverage({ ...options, target: { file } });
  expect(entire).toMatchObject({
    needsFreshCoverage: false,
    files: [
      {
        state: "observed",
        lines: [4, 5],
        branches: [{ line: 5, name: "0.3" }],
        functions: [{ line: 4, name: "bar" }],
        tests: ["other test", "sample test"],
      },
    ],
  });
  const one = await queryCoverage({ ...options, target: { file, symbol: "foo" } });
  expect(one.files[0]).toMatchObject({
    state: "observed",
    lines: [],
    branches: [],
    functions: [],
    tests: ["sample test"],
    available: ["function", "line"],
  });
  expect((await queryCoverage({ ...options, target: { file, symbol: "nothing" } })).needsFreshCoverage).toBe(true);
  const cli = runCli(repo.root, ["coverage", file, "--lcov", "report.info", "--revision", "HEAD"]);
  expect(cli.exitCode).toBe(0);
  expect(cli.stdout).toContain("Uncovered: 2 lines, 1 branch, 1 function");
});

test("distinguishes absent, unverified, stale and reusable evidence after a commit", async () => {
  const repo = createFixtureRepo({ "src/demo.ts": source, "report.info": lcov });
  const revision = repo.head();
  const lcovOptions = { root: repo.root, lcov: "report.info", target: { file: "src/demo.ts" } };
  expect((await queryCoverage(lcovOptions)).files[0]?.state).toBe("unverified");
  expect((await queryCoverage({ ...lcovOptions, lcov: "missing.info" })).files[0]?.state).toBe("unobserved");
  repo.write("README.md", "unrelated change");
  repo.commit("land unrelated changes");
  expect((await queryCoverage({ ...lcovOptions, revision })).files[0]?.state).toBe("observed");
  repo.write("src/demo.ts", source.replace("return 2", "return 3"));
  const stale = await queryCoverage({ ...lcovOptions, revision, target: { diff: revision } });
  expect(stale.files).toContainEqual(expect.objectContaining({ path: "src/demo.ts", state: "stale", lines: [] }));
  expect(stale.needsFreshCoverage).toBe(true);
});

test("answers a diff from a current map and preserves paths Git would otherwise quote", async () => {
  const path = "with a tab\tfile.ts";
  const repo = createFixtureRepo({ [path]: source, ".gitignore": ".cache/\n" });
  const base = repo.head();
  const changed = source.replace("return 2", "return 3");
  repo.write(path, changed);
  const revision = repo.commit("update source");
  storeMap(`${repo.root}/.cache/bun-affected`, {
    version: MAP_VERSION,
    builtAt: new Date().toISOString(),
    revision,
    runtime: "test",
    tests: ["demo.test.ts"],
    seconds: [1],
    unjudged: [],
    sources: { [path]: { blob: gitBlob(changed), lines: [2, 2, 5, 5], hits: [["AQ==", [2, 2]]] } },
  });
  const query = await queryCoverage({ root: repo.root, target: { diff: base } });
  expect(query.files).toEqual([
    { path, state: "observed", lines: [5], branches: [], functions: [], tests: [], available: ["line"] },
  ]);
  const file = await queryCoverage({ root: repo.root, target: { file: path }, revision });
  expect(file.files[0]?.tests).toEqual(["demo.test.ts"]);
  await expect(queryCoverage({ root: repo.root, target: { file: "../outside.ts" } })).rejects.toThrow(
    "inside the project",
  );
});

test("checks all lines of an untracked diff input when a saved report covered identical source", async () => {
  const repo = createFixtureRepo({ ".gitignore": "report.info\n" });
  const base = repo.head();
  repo.write("src/demo.ts", source);
  const revision = repo.commit("add demo source");
  repo.git("reset", "--mixed", base);
  repo.write("report.info", lcov);
  const query = await queryCoverage({ root: repo.root, target: { diff: base }, lcov: "report.info", revision });
  expect(query.files[0]).toMatchObject({ path: "src/demo.ts", state: "observed", lines: [4, 5] });
});
