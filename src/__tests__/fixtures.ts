import type { FileContents } from "../types";

const UTIL = `export function double(value: number): number {
  return value * 2;
}

export function triple(value: number): number {
  return value * 3;
}
`;

/** A small project: one test per kind of link from a test to a source. */
export const fixture_linkedProject: FileContents = {
  "package.json": '{ "name": "fixture", "type": "module" }\n',
  ".gitignore": ".cache\n.marker\n",
  "src/util.ts": UTIL,
  "src/leaf.ts": 'export const leaf = (): string => "leaf";\n',
  "src/mid.ts": 'export * from "./leaf";\n',
  "src/barrel.ts": 'export { leaf } from "./mid";\n',
  "src/lazy.ts": 'export const lazy = (): string => "lazy";\n',
  "src/unrelated.ts": "export const unrelated = 1;\n",
  "src/page.html": "<h1>page</h1>\n",
  "src/mail/welcome.html": "<p>welcome</p>\n",
  "tests/double.test.ts": `import { expect, test } from "bun:test";
import { double } from "../src/util";

test("doubles", () => {
  expect(double(2)).toBe(4);
});
`,
  "tests/triple.test.ts": `import { expect, test } from "bun:test";
import { triple } from "../src/util";

test("triples", () => {
  expect(triple(2)).toBe(6);
});
`,
  "tests/reexport.test.ts": `import { expect, test } from "bun:test";
import { leaf } from "../src/barrel";

test("reaches the leaf through two re-exports", () => {
  expect(leaf()).toBe("leaf");
});
`,
  "tests/dynamic.test.ts": `import { expect, test } from "bun:test";

test("loads a module by a literal path", async () => {
  const { lazy } = await import("../src/lazy");
  expect(lazy()).toBe("lazy");
});
`,
  "tests/reads.test.ts": `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("reads a file by a path next to the test", () => {
  expect(readFileSync(join(import.meta.dir, "../src/page.html"), "utf8")).toBe("<h1>page</h1>\\n");
});
`,
  "tests/mail.test.ts": `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const template = "mail/welcome.html";

test("reads a file by a path from a source root", () => {
  expect(readFileSync(join(import.meta.dir, "../src", template), "utf8")).toBe("<p>welcome</p>\\n");
});
`,
  "tests/unrelated.test.ts": `import { expect, test } from "bun:test";
import { unrelated } from "../src/unrelated";

test("stands alone", () => {
  expect(unrelated).toBe(1);
});
`,
};

/** Tests the coverage map cannot speak for, on top of {@link fixture_linkedProject}. */
export const fixture_unjudgedTests: FileContents = {
  "src/branchy.ts": `export function branch(isSecond: boolean): string {
  if (isSecond) {
    return "second";
  }
  return "first";
}
`,
  "tests/unsteady.test.ts": `import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { branch } from "../src/branchy";

const marker = join(import.meta.dir, "../.marker");

test("runs other lines the second time it runs", () => {
  const isSecond = existsSync(marker);
  writeFileSync(marker, "ran");
  expect(typeof branch(isSecond)).toBe("string");
});
`,
  "src/spawned.ts": `export function spawnedOnly(): string {
  return "only in a child process";
}
`,
  "tests/spawns.test.ts": `import { expect, test } from "bun:test";
import { spawnedOnly } from "../src/spawned";

test("starts a process", () => {
  expect(typeof spawnedOnly).toBe("function");
  expect(Bun.spawnSync(["true"]).exitCode).toBe(0);
});
`,
  "src/doomed.ts": `export function doomed(): string {
  return "not what the test wants";
}
`,
  "tests/broken.test.ts": `import { expect, test } from "bun:test";
import { doomed } from "../src/doomed";

test("fails while the map is built", () => {
  expect(doomed()).toBe("never");
});
`,
};

/** Sources whose differences are judged in different ways, on top of {@link fixture_linkedProject}. */
export const fixture_judgedChanges: FileContents = {
  "src/kept.ts": `const helper = (value: number): number => {
  return value + 1;
};

export function viaHelper(value: number): number {
  return helper(value);
}
`,
  "tests/kept.test.ts": `import { expect, test } from "bun:test";
import { viaHelper } from "../src/kept";

test("calls the function that uses the helper", () => {
  expect(viaHelper(1)).toBe(2);
});
`,
  "tests/keptIdle.test.ts": `import { expect, test } from "bun:test";
import { viaHelper } from "../src/kept";

test("loads the module and calls nothing", () => {
  expect(typeof viaHelper).toBe("function");
});
`,
  "src/table.ts": `export const table = [1, 2, 3].map((value) => value * 2);

export function tableSize(): number {
  return table.length;
}
`,
  "tests/table.test.ts": `import { expect, test } from "bun:test";
import { tableSize } from "../src/table";

test("counts the table", () => {
  expect(tableSize()).toBe(3);
});
`,
  "src/dep.ts": 'export const dep = (): string => "dep";\n',
  "tests/dep.test.ts": `import { expect, test } from "bun:test";
import { dep } from "../src/dep";

test("has a dependency", () => {
  expect(dep()).toBe("dep");
});
`,
  "src/importer.ts": "export function importer(): number {\n  return 1;\n}\n",
  "tests/importer.test.ts": `import { expect, test } from "bun:test";
import { importer } from "../src/importer";

test("has no dependency yet", () => {
  expect(importer()).toBe(1);
});
`,
  "tests/lists.test.ts": `import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

test("lists the folder it is in", () => {
  expect(readdirSync(import.meta.dir).length).toBeGreaterThan(0);
  expect(join(import.meta.dir, "..").length).toBeGreaterThan(0);
});
`,
};
