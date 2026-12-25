import { afterEach, describe, expect, test } from "bun:test";
import assert from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildMap } from "../buildMap";
import { buildStoredMap } from "../buildStoredMap";
import { gitBlob } from "../gitBlob";
import { loadMap } from "../coverageMapStore";
import { readCoverageMap } from "../readCoverageMap";
import type { MapOutcome } from "../types";
import { fixture_linkedProject } from "./fixtures";
import { createFixtureRepo, createTempFolder, removeFixtureRepos } from "./helpers";

afterEach(removeFixtureRepos);

describe("building the map of a commit", () => {
  test("a commit before HEAD is built in a checkout of its own that is removed afterwards", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    const first = repo.head();
    repo.write("src/lazy.ts", 'export const lazy = (): string => "changed later";\n');
    repo.commit("change the lazy module");
    repo.write("src/uncommitted.ts", "export const uncommitted = 1;\n");

    const built = await buildStoredMap({ root: repo.root, commit: first, jobs: 2 });

    const map = loadMap(join(repo.root, ".cache/bun-affected"), first);
    assert(map);
    expect(built.revision).toBe(first);
    expect(map?.revision).toBe(first);
    expect(readCoverageMap(map).blob("src/lazy.ts")).toBe(gitBlob(fixture_linkedProject["src/lazy.ts"] ?? ""));
    expect(repo.git("worktree", "list").split("\n")).toHaveLength(1);
  });

  test("a checkout with uncommitted changes cannot give the map of its commit", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    repo.write("src/lazy.ts", 'export const lazy = (): string => "changed";\n');

    const run = buildStoredMap({ root: repo.root });

    await expect(run).rejects.toThrow(
      new Error(
        "a map records what the tests of a commit ran, and this checkout has uncommitted changes: commit or stash them first",
      ),
    );
  });

  test("a commit that does not exist is an error", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);

    const run = buildStoredMap({ root: repo.root, commit: "0000000" });

    await expect(run).rejects.toThrow(new Error("git has no commit 0000000"));
  });

  test("a folder that is not a git checkout is an error", async () => {
    const folder = createTempFolder();

    const run = buildStoredMap({ root: folder });

    await expect(run).rejects.toThrow(new Error(`${folder} is not a git checkout with a commit`));
  });
});

describe("running every test file on its own", () => {
  test("tells which file ended and how, and counts every file", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    const ended: string[] = [];
    const outcomes: MapOutcome[] = [];

    const built = await buildMap({
      root: repo.root,
      tests: ["tests/unrelated.test.ts", "tests/reads.test.ts"],
      jobs: 1,
      revision: repo.head(),
      runTwiceSeconds: 0,
      timings: { "tests/reads.test.ts": 1000 },
      done: (_ended, _of, file, outcome) => {
        ended.push(file);
        outcomes.push(outcome);
      },
    });

    expect(ended).toEqual(["tests/reads.test.ts", "tests/unrelated.test.ts"]);
    expect(outcomes).toEqual(["failed", "ran"]);
    expect(built.failed).toEqual(["tests/reads.test.ts"]);
    expect(built.unsteady).toEqual([]);
    expect(built.map.tests).toEqual(["tests/unrelated.test.ts", "tests/reads.test.ts"]);
    expect(built.map.unjudged).toEqual([1]);
  });

  test("keeps the log of a run in the output folder when one is given", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    const output = join(repo.root, ".cache/logs");

    await buildMap({
      root: repo.root,
      tests: ["tests/reads.test.ts"],
      jobs: 1,
      revision: repo.head(),
      outputDir: output,
    });

    expect(existsSync(join(output, "0", "log"))).toBe(true);
    expect(existsSync(join(output, "0", "lcov.info"))).toBe(false);
  });

  test("a build that is stopped is an error, not a partial map", async () => {
    const repo = createFixtureRepo(fixture_linkedProject);
    const stop = new AbortController();
    stop.abort();

    const run = buildMap({
      root: repo.root,
      tests: ["tests/unrelated.test.ts"],
      jobs: 1,
      revision: repo.head(),
      signal: stop.signal,
    });

    await expect(run).rejects.toThrow(new Error("the map was not built: the run was stopped"));
  });

  test("a test file that never ends is stopped, has failed, and leaves the map of the others", async () => {
    const repo = createFixtureRepo({
      ...fixture_linkedProject,
      "tests/hangs.test.ts":
        'import { test } from "bun:test";\n\ntest("sleeps", async () => {\n  await Bun.sleep(60_000);\n}, 70_000);\n',
    });
    const output = join(repo.root, ".cache/logs");
    const started = performance.now();

    const built = await buildMap({
      root: repo.root,
      tests: ["tests/hangs.test.ts", "tests/unrelated.test.ts"],
      jobs: 1,
      revision: repo.head(),
      maxRunSeconds: 3,
      outputDir: output,
    });

    expect(performance.now() - started).toBeLessThan(30_000);
    expect(built.failed).toEqual(["tests/hangs.test.ts"]);
    expect(built.map.unjudged).toEqual([0]);
    expect(readFileSync(join(output, "0", "log"), "utf8")).toContain("ended after 3 s, the limit of a run");
  });

  test("a build that is stopped while a test runs ends that test", async () => {
    const repo = createFixtureRepo({
      ...fixture_linkedProject,
      "tests/slow.test.ts":
        'import { test } from "bun:test";\n\ntest("sleeps", async () => {\n  await Bun.sleep(60_000);\n}, 70_000);\n',
    });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 700);
    const started = performance.now();

    const run = buildMap({
      root: repo.root,
      tests: ["tests/slow.test.ts"],
      jobs: 1,
      revision: repo.head(),
      signal: stop.signal,
    });

    await expect(run).rejects.toThrow(new Error("the map was not built: the run was stopped"));
    expect(performance.now() - started).toBeLessThan(20_000);
  });
});
