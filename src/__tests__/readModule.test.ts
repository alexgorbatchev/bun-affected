import { afterAll, describe, expect, test } from "bun:test";
import { createSourceReader } from "../createSourceReader";
import type { IModuleFacts } from "../types";

const sources = createSourceReader();

afterAll(sources.close);

async function read(text: string, path = "module.ts"): Promise<IModuleFacts> {
  return (await sources.parse(path, text)).module;
}

describe("reading what a module does", () => {
  test("lists the modules it loads by a fixed name, and not the ones it imports for types", async () => {
    const facts = await read(
      [
        'import a from "./a";',
        'import type { B } from "./b";',
        'export { c } from "./c";',
        'export type { D } from "./d";',
        'import e = require("./e");',
        'const f = await import("./f");',
        'const g = require("./g");',
      ].join("\n"),
    );

    expect(facts.imports).toEqual(["./a", "./c", "./e", "./f", "./g"]);
  });

  test("names each way it reaches outside the module graph, once and in a fixed order", async () => {
    const facts = await read(
      [
        'import { readFileSync } from "node:fs";',
        "globalThis.process.exit();",
        'eval("1");',
        "mock.module('./x', () => ({}));",
        "new WebSocket(url);",
        "fetch(url);",
        "fetch(other);",
        "import(name);",
        "require.resolve('./x');",
        "console.log(__filename, import.meta.main, Bun.env, process.argv, globalThis[key]);",
      ].join("\n"),
    );

    expect(facts.reaches).toEqual([
      "the built-in module node:fs",
      "Bun, beyond its pure helpers",
      "the process, beyond a named environment variable",
      "import.meta",
      "its own path",
      "require",
      "a module loaded by a computed name",
      "fetch",
      "a worker, a connection or built code",
      "eval",
      "a replaced module",
      "a global by a computed name",
      "Bun or the process through the global object",
    ]);
  });

  test("reaches nothing through comments, strings, types, pure helpers, named variables or a fixed read", async () => {
    const facts = await read(
      [
        "// process.exit() and fetch(url)",
        'const text = "Bun.spawn and require(x)";',
        "type Spawn = typeof Bun.spawn;",
        "let run: typeof process.exit;",
        "class Server implements Bun.Server {}",
        "const hash = Bun.hash(text);",
        "const level = process.env.LEVEL;",
        "const app = { fetch: () => 1 };",
        "app.fetch();",
        'const fixed = Bun.file(new URL("./data.txt", import.meta.url));',
      ].join("\n"),
    );

    expect({ reaches: facts.reaches, files: facts.files, env: facts.env }).toEqual({
      reaches: [],
      files: ["./data.txt"],
      env: ["LEVEL"],
    });
  });

  test("an environment variable that is written reaches the process", async () => {
    const facts = await read("process.env.LEVEL = 'debug';\n");

    expect({ reaches: facts.reaches, env: facts.env }).toEqual({
      reaches: ["the process, beyond a named environment variable"],
      env: ["LEVEL"],
    });
  });

  test("lists the strings that read as paths, without their query", async () => {
    const facts = await read("const a = '../view.ts?fresh';\nconst b = `src/data.json`;\nconst c = 'not a path';\n");

    expect(facts.paths).toEqual(["../view.ts", "src/data.json"]);
  });

  test("starts processes through Bun, a built-in module or a helper imported from Bun", async () => {
    const found = await Promise.all([
      read("Bun.spawn(['ls']);\n"),
      read('import { spawnSync } from "node:child_process";\n'),
      read('import { $ } from "bun";\n'),
      read("Bun.hash('x');\n"),
    ]);

    expect(found.map(({ startsProcess }) => startsProcess)).toEqual([true, true, true, false]);
  });

  test("starts a worker only by constructing one", async () => {
    const found = await Promise.all([read("new Worker('./w.ts');\n"), read("const Worker = 1;\n")]);

    expect(found.map(({ startsWorker }) => startsWorker)).toEqual([true, false]);
  });

  test("lists folders only when it also reads where it is", async () => {
    const found = await Promise.all([
      read("readdirSync(import.meta.dir);\n"),
      read("new Bun.Glob('*.ts').scanSync(process.cwd());\n"),
      read("readdirSync(made);\n"),
      read("console.log(__dirname);\n"),
    ]);

    expect(found.map(({ listsFolders }) => listsFolders)).toEqual([true, true, false, false]);
  });
});

describe("parsing a source once", () => {
  test("the same text with the same syntax is parsed once, wherever it is read from", async () => {
    const text = "export const a = 1;\n";

    const [first, second, other] = await Promise.all([
      sources.parse("src/a.ts", text),
      sources.parse("/root/elsewhere/b.ts", text),
      sources.parse("src/a.tsx", text),
    ]);

    expect({ isShared: first === second, isOtherSyntaxShared: first === other }).toEqual({
      isShared: true,
      isOtherSyntaxShared: false,
    });
  });

  test("the module graph reads a source the judging parsed from that parse", async () => {
    const text = "export const judged = 1;\n";
    const parsed = await sources.parse("src/judged.ts", text);

    const facts = await sources.module("/root/src/judged.ts", text);

    expect(facts).toBe(parsed.module);
  });

  test("a closed reader starts a new parser when it parses again", async () => {
    const reader = createSourceReader();
    await reader.parse("a.ts", "const a = 1;\n");
    await reader.close();

    const parsed = await reader.parse("a.ts", "const a = 1;\n");
    await reader.close();

    expect(parsed.source.lines.map(({ isCode }) => isCode)).toEqual([true, false]);
  });
});
