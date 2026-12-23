import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createModuleGraph } from "../createModuleGraph";
import { createSourceReader } from "../createSourceReader";
import { createFixtureRepo, removeFixtureRepos } from "./helpers";

const sources = createSourceReader();

afterEach(removeFixtureRepos);
afterAll(sources.close);

const GRAPH_TEST = `import { test } from "bun:test";
import { readFileSync } from "node:fs";
import pkg from "pkg";
import scoped from "@scope/lib";
import data from "../src/data.json";
import { shared } from "../src/shared?fresh";
import { missing } from "../src/missing";

const fixed = Bun.file(new URL("../src/fixed.txt", import.meta.url));
const level = process.env.LEVEL;
const view = "../src/view.ts";

test("uses everything", async () => {
  readFileSync(view);
  console.log(pkg, scoped, data, shared, missing, fixed, level);
});
`;

const PROJECT = {
  "package.json": "{}\n",
  "node_modules/pkg/package.json": '{ "name": "pkg", "version": "1.2.3" }\n',
  "node_modules/pkg/index.js": "export default 1;\n",
  "node_modules/@scope/lib/package.json": '{ "name": "@scope/lib", "version": "0.0.1" }\n',
  "node_modules/@scope/lib/index.js": "export default 2;\n",
  "src/data.json": "{}\n",
  "src/fixed.txt": "fixed\n",
  "src/shared.ts": 'export const shared = "shared";\n',
  "src/view.ts": 'import { deep } from "./deep";\n\nexport const view = deep;\n',
  "src/deep.ts": "export const deep = 1;\n",
  "tests/graph.test.ts": GRAPH_TEST,
  "tests/closed.test.ts":
    'import { test } from "bun:test";\nimport { shared } from "../src/shared";\n\ntest("closed", () => {\n  console.log(shared);\n});\n',
};

describe("reading what a test depends on", async () => {
  test("lists the modules it loads, the files it names, the packages and the variables, and why it is open", async () => {
    const repo = createFixtureRepo(PROJECT);

    const inputs = await createModuleGraph(repo.root, sources).inputs("tests/graph.test.ts");

    expect(inputs).toEqual({
      modules: ["src/data.json", "src/fixed.txt", "src/shared.ts", "tests/graph.test.ts"],
      named: ["src/deep.ts", "src/view.ts"],
      packages: ["@scope/lib@0.0.1", "pkg@1.2.3"],
      env: ["LEVEL"],
      open: [
        "tests/graph.test.ts: a module that cannot be found (../src/missing)",
        "tests/graph.test.ts: the built-in module node:fs",
      ],
    });
  });

  test("tells two commits of a package with the same version apart", async () => {
    const packagesAt = async (commit: string): Promise<string[]> => {
      const repo = createFixtureRepo({ ...PROJECT, "node_modules/pkg/.bun-tag": `owner-pkg-${commit}` });
      return (await createModuleGraph(repo.root, sources).inputs("tests/graph.test.ts")).packages;
    };

    expect(await packagesAt("1111111")).toEqual(["@scope/lib@0.0.1", "pkg@1.2.3#owner-pkg-1111111"]);
    expect(await packagesAt("2222222")).toEqual(["@scope/lib@0.0.1", "pkg@1.2.3#owner-pkg-2222222"]);
  });

  test("a test that reaches nothing outside its modules is closed", async () => {
    const repo = createFixtureRepo(PROJECT);

    const inputs = await createModuleGraph(repo.root, sources).inputs("tests/closed.test.ts");

    expect(inputs).toEqual({
      modules: ["src/shared.ts", "tests/closed.test.ts"],
      named: [],
      packages: [],
      env: [],
      open: [],
    });
  });

  test("lists the files a module loads or names itself", async () => {
    const repo = createFixtureRepo(PROJECT);

    expect(await createModuleGraph(repo.root, sources).loads("tests/graph.test.ts")).toEqual([
      "src/fixed.txt",
      "src/data.json",
      "src/shared.ts",
      "src/view.ts",
    ]);
  });

  test("a string names a file under a source root, and not one the root does not hold", async () => {
    const repo = createFixtureRepo({
      ...PROJECT,
      "tests/rooted.test.ts":
        'import { readFileSync } from "node:fs";\n\nreadFileSync("view.ts");\nreadFileSync("nowhere.ts");\n',
    });

    const inputs = await createModuleGraph(repo.root, sources, ["src"]).inputs("tests/rooted.test.ts");

    expect(inputs.named).toEqual(["src/deep.ts", "src/view.ts"]);
  });
});
