import { afterAll, describe, expect, test } from "bun:test";
import { createSourceReader } from "../createSourceReader";
import { diffImports } from "../diffImports";
import { lostExports } from "../lostExports";
import { parseHunks } from "../parseHunks";
import type { ILineFacts, IReadSource } from "../types";

const sources = createSourceReader();

afterAll(sources.close);

async function read(text: string, path = "module.ts"): Promise<IReadSource> {
  return (await sources.parse(path, text)).source;
}

function linesWith(source: IReadSource, fact: keyof ILineFacts): number[] {
  return source.lines
    .map((facts, at) => ({ line: at + 1, isSet: Boolean(facts[fact]) }))
    .filter(({ isSet }) => isSet)
    .map(({ line }) => line);
}

describe("reading a source for judging", () => {
  test("marks lines that hold code, and not comments, JSDoc or blank lines", async () => {
    const source = await read("// note\n/* start\n still */\nconst a = 1; /* after */\n/** doc */\n\nconst b = 2;\n");

    expect(linesWith(source, "isCode")).toEqual([4, 7]);
  });

  test("takes every line of a string written over several lines as code, even one that reads as a comment", async () => {
    const source = await read("const a = `one\n// two\n/* three */`;\n");

    expect(linesWith(source, "isCode")).toEqual([1, 2, 3]);
  });

  test("reads default, namespace, named and renamed imports, and skips type names", async () => {
    const source = await read(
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

  test("reads an import written over several lines with a comment in it, and an import of a CommonJS module", async () => {
    const source = await read('import {\n  a, // the first\n  b,\n} from "./x";\nimport c = require("./c");\n');

    expect(
      source.imports.map(({ first, last, source: from, names }) => ({ first, last, from, names: [...names] })),
    ).toEqual([
      {
        first: 1,
        last: 4,
        from: "./x",
        names: [
          ["a", "a"],
          ["b", "b"],
        ],
      },
      { first: 5, last: 5, from: "./c", names: [["c", "*"]] },
    ]);
  });

  test("marks the lines that only declare types", async () => {
    const source = await read(
      "export interface A {\n  a: number;\n}\ntype B = string;\ndeclare const c: number;\nconst d: B = 'd';\n",
    );

    expect(linesWith(source, "isType")).toEqual([1, 2, 3, 4, 5]);
  });

  test("marks lines whose first token closes a bracket, and not the end of a string's expression", async () => {
    const source = await read("const a = [\n  1,\n];\nconst b = `${\n  a\n}`;\nif (a) {\n}\n");

    expect(linesWith(source, "isCloser")).toEqual([3, 8]);
  });

  test("marks the lines that start function declarations of the module", async () => {
    const source = await read("export function a() {}\nexport default async function () {}\nconst b = () => 1;\n");

    expect(linesWith(source, "isFunction")).toEqual([1, 2]);
  });

  test("marks declarations that run nothing when the module loads", async () => {
    const source = await read(
      [
        "export const a = 1;",
        "let b;",
        "const c = -1, d = 'd', e = undefined;",
        "export const f = async (",
        "  value: number,",
        "): Promise<number> => value;",
        "export abstract class G {",
        "  static h = 1;",
        "}",
        "const i = build();",
        "@decorated",
        "class J {}",
        "class K {",
        "  static l = build();",
        "}",
        "class M {",
        "  static {}",
        "}",
        "const { n } = o;",
      ].join("\n"),
    );

    expect(linesWith(source, "isQuiet")).toEqual([1, 2, 3, 4, 7]);
  });

  test("lists the lines that refer to a name, and not a property, a key, a string or a comment by that name", async () => {
    const source = await read(
      "const a = 1;\nconst b = { a };\nconst c = { a: 2 };\nb.a;\nconst d = 'a';\n// a\nfoo(a);\n<X a={1} />;\n",
      "module.tsx",
    );

    expect(source.uses.get("a")).toEqual([1, 2, 7]);
  });
});

describe("what a change of imports does", () => {
  test("a name that comes from another module changes the lines that use it", async () => {
    const old = await read('import { a } from "./a";\nexport const x = a();\nexport const y = 1;\n');
    const now = await read('import { a } from "./b";\nexport const x = a();\nexport const y = 1;\n');

    expect(diffImports(old, now)).toEqual({ names: ["a"], uses: [2], came: ["./b"], effects: [] });
  });

  test("an import for effects that came or went changes what loading the file does", async () => {
    const old = await read('import "./one";\nexport const x = 1;\n');
    const now = await read('import "./two";\nexport const x = 1;\n');

    expect(diffImports(old, now)).toEqual({ names: [], uses: [], came: [], effects: ["./one", "./two"] });
  });

  test("a name added from a module the file already loaded changes nothing by itself", async () => {
    const old = await read('import { a } from "./a";\nexport const x = a();\n');
    const now = await read('import { a, b } from "./a";\nexport const x = a();\n');

    expect(diffImports(old, now)).toEqual({ names: [], uses: [], came: [], effects: [] });
  });
});

describe("what a change takes out of a module", () => {
  test("lists the names exported as values that are no longer exported", async () => {
    const old = await read(
      "export function f() {}\nexport const g = 1;\nexport { h as i, type J };\nexport type K = 1;\nexport declare const l: number;\n",
    );
    const now = await read("export const g = 1;\nexport { h as i };\n");

    expect(lostExports(old, now)).toEqual(["f"]);
  });

  test("lists destructured names, the default export and modules re-exported whole", async () => {
    const old = await read(
      'export const { a, b: [c] } = o;\nexport default build();\nexport * from "./d";\nexport * as e from "./e";\nexport class F {}\n',
    );
    const now = await read("export const { a } = o;\nexport class F {}\n");

    expect(lostExports(old, now)).toEqual(["* from ./d", "c", "default", "e"]);
  });
});

describe("a function a module keeps in a variable", () => {
  test("is named by an arrow function, a function expression and an arrow with a return type", async () => {
    const source = await read(
      [
        "const a = (x: number) => x;",
        "const b = async function () {};",
        "let c = (x: (y: number) => number): number => x(1);",
        "var d = value => value;",
        "const e = (",
        "  value: number,",
        ") => value;",
      ].join("\n"),
    );

    expect(source.lines.map(({ kept }) => kept)).toEqual(["a", "b", "c", "d", "e", undefined, undefined]);
  });

  test("is not named for a value that only looks like one", async () => {
    const source = await read(
      "const a = 1;\nconst b = (1 + 2) * 3;\nexport const c = () => 1;\nconst d = build(() => 1);\n",
    );

    expect(source.lines.map(({ kept }) => kept)).toEqual([undefined, undefined, undefined, undefined, undefined]);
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
