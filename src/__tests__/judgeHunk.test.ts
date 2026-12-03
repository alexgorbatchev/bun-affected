import { afterAll, describe, expect, test } from "bun:test";
import { createSourceReader } from "../createSourceReader";
import { judgeHunk } from "../judgeHunk";
import type { IHunk, Judgement, LinesPredicate } from "../types";

const sources = createSourceReader();

afterAll(sources.close);

async function judge(
  oldText: string,
  newText: string,
  hunk: IHunk,
  isExecutable: LinesPredicate = () => true,
): Promise<Judgement> {
  const [old, now] = await Promise.all([sources.parse("module.ts", oldText), sources.parse("module.ts", newText)]);
  return judgeHunk(old.source, now.source, hunk, isExecutable);
}

const FUNCTION_ONE = "export function one(): number {\n  return 1;\n}\n";

describe("judging one difference", async () => {
  test("a comment that changed is inert", async () => {
    const judgement = await judge("const a = 1;\n// old\nconst b = 2;\n", "const a = 1;\n// new\nconst b = 2;\n", {
      oldStart: 2,
      oldCount: 1,
      newStart: 2,
      newCount: 1,
    });

    expect(judgement).toEqual({ kind: "inert" });
  });

  test("a difference in import statements only is left to the import judgement", async () => {
    const judgement = await judge(
      'import { a } from "./a";\nexport const x = a;\n',
      'import { a, b } from "./a";\nexport const x = a;\n',
      { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 },
    );

    expect(judgement).toEqual({ kind: "imports" });
  });

  test("a change inside a function is the block from its header to its last line of code", async () => {
    const judgement = await judge(FUNCTION_ONE, "export function one(): number {\n  return 2;\n}\n", {
      oldStart: 2,
      oldCount: 1,
      newStart: 2,
      newCount: 1,
    });

    expect(judgement).toEqual({ kind: "lines", first: 1, last: 2 });
  });

  test("a block with no executable line is widened to the block around it", async () => {
    const text = "export function f(value: number): number {\n  if (value) {\n    return 1;\n  }\n  return 2;\n}\n";
    const changed = text.replace("return 1;", "return 3;");

    const judgement = await judge(
      text,
      changed,
      { oldStart: 3, oldCount: 1, newStart: 3, newCount: 1 },
      (first) => first === 1,
    );

    expect(judgement).toEqual({ kind: "lines", first: 1, last: 5 });
  });

  test("a changed statement of the module runs when the module loads", async () => {
    const judgement = await judge("const a = 1;\nconsole.log(a);\n", "const a = 1;\nconsole.log(a + 1);\n", {
      oldStart: 2,
      oldCount: 1,
      newStart: 2,
      newCount: 1,
    });

    expect(judgement).toEqual({ kind: "loaded", why: "a statement of the module (console.log(a);)" });
  });

  test("indented code with nothing around it runs when the module loads", async () => {
    const judgement = await judge("  return 1;\n", "  return 2;\n", {
      oldStart: 1,
      oldCount: 1,
      newStart: 1,
      newCount: 1,
    });

    expect(judgement).toEqual({ kind: "loaded", why: "changed code with no block around it" });
  });

  test("a changed type does nothing at run time", async () => {
    const judgement = await judge("export type A = {\n  a: number;\n};\n", "export type A = {\n  a: string;\n};\n", {
      oldStart: 2,
      oldCount: 1,
      newStart: 2,
      newCount: 1,
    });

    expect(judgement).toEqual({ kind: "inert" });
  });

  test("a function kept in a variable is judged by the lines that use it", async () => {
    const text =
      "const helper = (value: number): number => {\n  return value + 1;\n};\n\nexport const use = (): number => helper(1);\n";

    const judgement = await judge(text, text.replace("value + 1", "value + 2"), {
      oldStart: 2,
      oldCount: 1,
      newStart: 2,
      newCount: 1,
    });

    expect(judgement).toEqual({ kind: "uses", name: "helper", first: 1, last: 3 });
  });

  test("a function kept in a variable and written on one line is judged by the lines that use it", async () => {
    const judgement = await judge(
      "const helper = (value: number): number => value;\nexport const use = helper;\n",
      "const helper = (value: number): number => value + 1;\nexport const use = helper;\n",
      { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 },
    );

    expect(judgement).toEqual({ kind: "uses", name: "helper", first: 1, last: 1 });
  });

  test("a function added on its own changes nothing that ran", async () => {
    const judgement = await judge("export const a = 1;\n", `export const a = 1;\n${FUNCTION_ONE}`, {
      oldStart: 1,
      oldCount: 0,
      newStart: 2,
      newCount: 3,
    });

    expect(judgement).toEqual({ kind: "inert" });
  });

  test("a plain declaration added on its own changes nothing that ran", async () => {
    const judgement = await judge("export const a = 1;\n", "export const a = 1;\nexport const b = 2;\n", {
      oldStart: 1,
      oldCount: 0,
      newStart: 2,
      newCount: 1,
    });

    expect(judgement).toEqual({ kind: "inert" });
  });

  test("a value computed at the top of the module that is added runs when the module loads", async () => {
    const judgement = await judge("export const a = 1;\n", "export const a = 1;\nexport const b = build();\n", {
      oldStart: 1,
      oldCount: 0,
      newStart: 2,
      newCount: 1,
    });

    expect(judgement).toEqual({ kind: "loaded", why: "a statement of the module (export const b = build();)" });
  });

  test("a function that is taken away is the block it was", async () => {
    const old = `${FUNCTION_ONE}\nexport function two(): number {\n  return 2;\n}\n`;

    const judgement = await judge(old, `${FUNCTION_ONE}`, { oldStart: 5, oldCount: 3, newStart: 4, newCount: 0 });

    expect(judgement).toEqual({ kind: "lines", first: 5, last: 7 });
  });

  test("a function taken away that no test could run is inert", async () => {
    const old = `${FUNCTION_ONE}\nexport function two(): number {\n  return 2;\n}\n`;

    const judgement = await judge(
      old,
      `${FUNCTION_ONE}`,
      { oldStart: 5, oldCount: 3, newStart: 4, newCount: 0 },
      () => false,
    );

    expect(judgement).toEqual({ kind: "inert" });
  });

  test("a closing line added after a block changes nothing that runs", async () => {
    const judgement = await judge(`${FUNCTION_ONE}`, `${FUNCTION_ONE}}\n`, {
      oldStart: 3,
      oldCount: 0,
      newStart: 4,
      newCount: 1,
    });

    expect(judgement).toEqual({ kind: "inert" });
  });
});
