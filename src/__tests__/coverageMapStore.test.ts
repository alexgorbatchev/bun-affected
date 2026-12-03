import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { findNearestMap, loadMap, storeMap } from "../coverageMapStore";
import { createCollector } from "../createCollector";
import { gitBlob } from "../gitBlob";
import { readCoverageMap } from "../readCoverageMap";
import type { ICoverageMap } from "../types";
import { createFixtureRepo, removeFixtureRepos } from "./helpers";

afterEach(removeFixtureRepos);

const SOURCE = "export function f() {\n  return 1;\n}\n";
const contents = new Map([["src/x.ts", SOURCE]]);

function mapOf(revision: string, builtAt: string): ICoverageMap {
  const collector = createCollector(["a.test.ts"]);
  collector.add(0, { hits: new Map([["src/x.ts", { lines: [1, 2], hit: [1, 2] }]]), isPassed: true, seconds: 1 });
  return collector.finish({ revision, builtAt, runtime: "bun test" }, () => SOURCE);
}

describe("gathering the coverage of each test", () => {
  const tests = ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"];

  function gather(): ICoverageMap {
    const collector = createCollector(tests);
    collector.add(0, {
      hits: new Map([["src/x.ts", { lines: [1, 2, 3, 4], hit: [1, 2] }]]),
      isPassed: true,
      seconds: 1.5,
    });
    collector.add(1, {
      hits: new Map([["src/x.ts", { lines: [1, 2, 3, 4], hit: [1, 3] }]]),
      isPassed: true,
      seconds: 2,
    });
    collector.add(2, { hits: new Map([["src/x.ts", { lines: [1, 2, 3, 4], hit: [4] }]]), isPassed: false, seconds: 3 });
    collector.add(3, { hits: new Map([["src/gone.ts", { lines: [1], hit: [1] }]]), isPassed: true, seconds: 0 });
    return collector.finish({ revision: "r1", builtAt: "2026-01-01T00:00:00.000Z", runtime: "bun test" }, (path) =>
      contents.get(path),
    );
  }

  test("a test that failed or left no coverage is unjudged and adds no lines, and a source that is gone is left out", () => {
    const map = gather();

    expect(map.unjudged).toEqual([2]);
    expect(map.seconds).toEqual([1.5, 2, 3, 0]);
    expect(Object.keys(map.sources)).toEqual(["src/x.ts"]);
    expect(map.sources["src/x.ts"]?.blob).toBe(gitBlob(SOURCE));
    expect(map.sources["src/x.ts"]?.lines).toEqual([1, 4]);
  });

  test("answers which tests ran which lines of a source", () => {
    const reader = readCoverageMap(gather());

    expect(reader.has("src/x.ts")).toBe(true);
    expect(reader.has("src/gone.ts")).toBe(false);
    expect(reader.blob("src/x.ts")).toBe(gitBlob(SOURCE));
    expect(reader.ran("src/x.ts", 1, 1)).toEqual(["a.test.ts", "b.test.ts"]);
    expect(reader.ran("src/x.ts", 2, 2)).toEqual(["a.test.ts"]);
    expect(reader.ran("src/x.ts", 3, 3)).toEqual(["b.test.ts"]);
    expect(reader.ran("src/x.ts", 4, 4)).toEqual([]);
    expect(reader.loaded("src/x.ts")).toEqual(["a.test.ts", "b.test.ts"]);
    expect([
      reader.isExecutable("src/x.ts", 4, 9),
      reader.isExecutable("src/x.ts", 5, 9),
      reader.isExecutable("src/y.ts", 1, 9),
    ]).toEqual([true, false, false]);
    expect(tests.map(reader.isJudged)).toEqual([true, true, false, true]);
    expect([reader.isJudged("e.test.ts"), reader.seconds("b.test.ts"), reader.seconds("e.test.ts")]).toEqual([
      false,
      2,
      undefined,
    ]);
  });
});

describe("keeping maps", () => {
  test("a stored map is read back whole", () => {
    const dir = createFixtureRepo({}).root;
    const map = mapOf("aaa", "2026-01-01T00:00:00.000Z");

    const path = storeMap(dir, map);

    expect(path).toBe(join(dir, "aaa.json.gz"));
    expect(loadMap(dir, "aaa")).toEqual(map);
  });

  test("a file that is not a map of this version is not read", () => {
    const dir = createFixtureRepo({}).root;
    writeFileSync(join(dir, "bad.json.gz"), "not gzip");
    writeFileSync(join(dir, "old.json.gz"), gzipSync(JSON.stringify({ ...mapOf("old", "x"), version: 0 })));
    writeFileSync(
      join(dir, "odd.json.gz"),
      gzipSync(JSON.stringify({ ...mapOf("odd", "x"), sources: { a: { blob: 1 } } })),
    );

    expect([loadMap(dir, "bad"), loadMap(dir, "old"), loadMap(dir, "odd"), loadMap(dir, "missing")]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("only the newest maps are kept, by when they were built, and no partial file is left", () => {
    const dir = join(createFixtureRepo({}).root, "maps");

    storeMap(dir, mapOf("first", "2026-01-01T00:00:00.000Z"), 2);
    storeMap(dir, mapOf("third", "2026-03-01T00:00:00.000Z"), 2);
    storeMap(dir, mapOf("second", "2026-02-01T00:00:00.000Z"), 2);

    expect(readdirSync(dir).sort()).toEqual(["second.json.gz", "third.json.gz"]);
  });

  test("the nearest map is the first of the commits, nearest first, that has one", () => {
    const dir = createFixtureRepo({}).root;
    storeMap(dir, mapOf("c2", "2026-01-01T00:00:00.000Z"));
    storeMap(dir, mapOf("c4", "2026-01-02T00:00:00.000Z"));

    expect(findNearestMap(dir, ["c0", "c1", "c2", "c3", "c4"])?.revision).toBe("c2");
    expect(findNearestMap(dir, ["c0", "c1"])).toBeUndefined();
    expect(findNearestMap(join(dir, "nowhere"), ["c2"])).toBeUndefined();
    expect(existsSync(join(dir, "c2.json.gz"))).toBe(true);
  });
});
