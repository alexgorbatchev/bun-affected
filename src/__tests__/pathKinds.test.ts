import { describe, expect, test } from "bun:test";
import { findEverything } from "../findEverything";
import { isScript, isTestFile, matchesPath } from "../pathKinds";
import type { IEverythingRule } from "../types";

describe("kinds of path", () => {
  test("scripts are the files Bun loads and covers", () => {
    expect(["a.ts", "a.tsx", "a.js", "a.jsx", "a.mjs", "a.cts", "a.html", "a.json", "a.css"].map(isScript)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  test("test files are named test or spec with a dot or an underscore", () => {
    expect(
      ["a.test.ts", "a.spec.tsx", "a_test.js", "a_spec.mjs", "test.ts", "a.tests.ts", "a.test.json"].map(isTestFile),
    ).toEqual([true, true, true, true, false, false, false]);
  });
});

describe("matching a path", () => {
  test("a glob matches the whole path", () => {
    expect([
      matchesPath("tsconfig.base.json", "tsconfig*.json"),
      matchesPath("src/tsconfig.json", "tsconfig*.json"),
    ]).toEqual([true, false]);
  });

  test("a regular expression is tested against the path, however often it is used", () => {
    const pattern = /^shared\//g;

    expect([
      matchesPath("shared/a.ts", pattern),
      matchesPath("shared/b.ts", pattern),
      matchesPath("src/a.ts", pattern),
    ]).toEqual([true, true, false]);
  });

  test("a list matches any of its patterns, and a glob that starts with ! excludes", () => {
    const match = ["shared/**", /\.snap$/, "!shared/notes.md"];

    expect([
      matchesPath("shared/a/b.ts", match),
      matchesPath("x/y.snap", match),
      matchesPath("shared/notes.md", match),
      matchesPath("src/a.ts", match),
    ]).toEqual([true, true, false, false]);
  });
});

describe("paths that select every test", () => {
  const rules: IEverythingRule[] = [
    { match: "package.json", reason: "dependencies" },
    { match: "helpers/**", reason: "a helper", scriptsByLines: true, otherReason: "a helper that is not a script" },
    { match: "fixtures/**", reason: "a fixture", scriptsByLines: true },
  ];

  test("the first rule that matches names the path", () => {
    expect(findEverything(rules, "package.json", false)).toEqual({ path: "package.json", what: "dependencies" });
    expect(findEverything(rules, "helpers/a.ts", false)).toEqual({ path: "helpers/a.ts", what: "a helper" });
    expect(findEverything(rules, "src/a.ts", false)).toBeUndefined();
  });

  test("by lines, a script that a rule leaves to the lines is not named, and a file that is not a script is", () => {
    expect(findEverything(rules, "helpers/a.ts", true)).toBeUndefined();
    expect(findEverything(rules, "helpers/data.json", true)).toEqual({
      path: "helpers/data.json",
      what: "a helper that is not a script",
    });
    expect(findEverything(rules, "fixtures/data.json", true)).toEqual({
      path: "fixtures/data.json",
      what: "a fixture",
    });
  });
});
