import { describe, expect, test } from "bun:test";
import { rangesOverlap, toRanges } from "../lineRanges";
import { parseLcov } from "../parseLcov";

describe("reading an lcov report", () => {
  test("keeps relative paths, makes absolute ones relative to the root and leaves out packages and outside files", () => {
    const report = [
      "SF:src/a.ts",
      "DA:1,1",
      "DA:2,0",
      "end_of_record",
      "SF:/work/project/src/b.ts?fresh",
      "DA:4,3",
      "end_of_record",
      "SF:/work/project/node_modules/pkg/index.js",
      "DA:1,1",
      "end_of_record",
      "SF:/elsewhere/c.ts",
      "DA:1,1",
      "end_of_record",
      "SF:src/a.ts",
      "DA:3,1",
      "end_of_record",
    ].join("\n");

    const hits = parseLcov(report, "/work/project");

    expect([...hits]).toEqual([
      ["src/a.ts", { lines: [1, 2, 3], hit: [1, 3] }],
      ["src/b.ts", { lines: [4], hit: [4] }],
    ]);
  });
});

describe("line ranges", () => {
  test("joins consecutive lines into first and last pairs", () => {
    expect(toRanges([1, 2, 3, 5, 7, 8])).toEqual([1, 3, 5, 5, 7, 8]);
  });

  test("finds whether any range touches the lines asked for", () => {
    const ranges = [1, 3, 10, 12];

    expect([rangesOverlap(ranges, 3, 4), rangesOverlap(ranges, 4, 9), rangesOverlap(ranges, 12, 20)]).toEqual([
      true,
      false,
      true,
    ]);
  });
});
