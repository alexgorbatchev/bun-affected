import { describe, expect, test } from "bun:test";
import { diffImports } from "../diffImports";
import { keptFunction } from "../keptFunction";
import { lostExports } from "../lostExports";
import { parseHunks } from "../parseHunks";
import { readSource } from "../readSource";

describe("reading a source for judging", () => {
  test("marks the lines of line comments and block comments, and not code after a comment", () => {
    const source = readSource("// note\n/* start\n still */\nconst a = 1; /* after */\n");

    expect(source.comment).toEqual([true, true, true, false, false]);
  });

  test("reads default, namespace, named and renamed imports, and skips type names", () => {
    const source = readSource(
      'import a, { b as c, type D, e } from "./x";\nimport * as ns from "./y";\nimport type { T } from "./t";\nimport "./effect";\nimport { type U } from "./u";\n',
    );

    expect(
      source.imports.map(({ source: from, isTypeOnly, names }) => ({ from, isTypeOnly, names: [...names] })),
    ).toEqual([
      {
        from: "./x",
        isTypeOnly: false,
        names: [
          ["a", "default"],
          ["c", "b"],
          ["e", "e"],
        ],
      },
      { from: "./y", isTypeOnly: false, names: [["ns", "*"]] },
      { from: "./t", isTypeOnly: true, names: [["T", "T"]] },
      { from: "./effect", isTypeOnly: false, names: [] },
      { from: "./u", isTypeOnly: true, names: [] },
    ]);
  });
});

describe("what a change of imports does", () => {
  test("a name that comes from another module changes the lines that use it", () => {
    const old = readSource('import { a } from "./a";\nexport const x = a();\nexport const y = 1;\n');
    const now = readSource('import { a } from "./b";\nexport const x = a();\nexport const y = 1;\n');

    expect(diffImports(old, now)).toEqual({ names: ["a"], uses: [2], came: ["./b"], effects: [] });
  });

  test("an import for effects that came or went changes what loading the file does", () => {
    const old = readSource('import "./one";\nexport const x = 1;\n');
    const now = readSource('import "./two";\nexport const x = 1;\n');

    expect(diffImports(old, now)).toEqual({ names: [], uses: [], came: [], effects: ["./one", "./two"] });
  });

  test("a name added from a module the file already loaded changes nothing by itself", () => {
    const old = readSource('import { a } from "./a";\nexport const x = a();\n');
    const now = readSource('import { a, b } from "./a";\nexport const x = a();\n');

    expect(diffImports(old, now)).toEqual({ names: [], uses: [], came: [], effects: [] });
  });
});

describe("what a change takes out of a module", () => {
  test("lists the names exported as values that are no longer exported", () => {
    const old = "export function f() {}\nexport const g = 1;\nexport { h as i, type J };\nexport type K = 1;\n";
    const now = "export const g = 1;\nexport { h as i };\n";

    expect(lostExports(old, now)).toEqual(["f"]);
  });
});

describe("a function a module keeps in a variable", () => {
  test("is named by an arrow function, a function expression and an arrow with a return type", () => {
    expect([
      keptFunction("const a = (x: number) => x;"),
      keptFunction("const b = async function () {};"),
      keptFunction("let c = (x: (y: number) => number): number => x(1);"),
      keptFunction("var d = value => value;"),
    ]).toEqual(["a", "b", "c", "d"]);
  });

  test("is not named for a value that only looks like one", () => {
    expect([
      keptFunction("const a = 1;"),
      keptFunction("const b = (1 + 2) * 3;"),
      keptFunction("export const c = () => 1;"),
      keptFunction("const d = build(() => 1);"),
    ]).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("reading differences", () => {
  test("reads the line numbers and counts of each hunk, with a missing count as one", () => {
    expect(parseHunks("@@ -1 +1 @@\n-a\n+b\n@@ -3,0 +4,2 @@\n+c\n+d\n")).toEqual([
      { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 },
      { oldStart: 3, oldCount: 0, newStart: 4, newCount: 2 },
    ]);
  });
});
