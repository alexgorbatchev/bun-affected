import { afterEach, expect, test } from "bun:test";
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { runBunBatch } from "../runBunBatch";
import { createBunAdapter } from "../createBunAdapter";
import { planAdapterRun } from "../planAdapterRun";
import { runAdapterTests } from "../runAdapterTests";
import { createFixtureRepo, removeFixtureRepos } from "./helpers";

afterEach(removeFixtureRepos);

test("uses an ordinary Bun batch and invalidates only consumers of changed files", async () => {
  const repo = createFixtureRepo({
    "bunfig.toml": '[test]\nroot = "tests"\npreload = ["./setup.ts"]\n',
    "setup.ts": "import './setup-helper.ts';",
    "setup-helper.ts": "export const value = 1;",
    "value.ts": "export const value = 1;",
    "tests/a&b.test.ts": `
      import { describe, expect, test } from 'bun:test';
      import { value } from '../value';
      describe('nested', () => test('works', () => expect(value).toBeGreaterThan(0)));
    `,
    "tests/nested/a&b.test.ts": "import { test } from 'bun:test'; test('works', () => {});",
    "outside.test.ts": "throw new Error('outside the test root');",
  });
  const options = { root: repo.root, adapter: createBunAdapter({ root: repo.root }) };
  expect(await runAdapterTests(options)).toMatchObject({
    exitCode: 0,
    results: [
      { id: "tests/a&b.test.ts", outcome: "passed" },
      { id: "tests/nested/a&b.test.ts", outcome: "passed" },
    ],
  });
  expect((await planAdapterRun(options)).selected).toEqual([]);
  repo.write("value.ts", "export const value = -1;");
  expect((await planAdapterRun(options)).selected).toMatchObject([
    { id: "tests/a&b.test.ts", file: "tests/a&b.test.ts", reason: "inputs-changed", durationMs: expect.any(Number) },
  ]);
  expect(await runAdapterTests(options)).toMatchObject({
    exitCode: 1,
    results: [{ id: "tests/a&b.test.ts", outcome: "failed" }],
  });
  repo.write("setup-helper.ts", "export const value = 2;");
  expect((await planAdapterRun(options)).selected.map(({ id }) => id)).toEqual([
    "tests/a&b.test.ts",
    "tests/nested/a&b.test.ts",
  ]);
});

test("uses explicit test globs, runtime environment and a per-file boundary for open inputs", async () => {
  const repo = createFixtureRepo({
    "bunfig.toml": '[test]\npreload = ["./setup.ts"]\n',
    "setup.ts": "void 0;",
    "inputs/selected.json": "{}",
    "inputs/other.json": "{}",
    "tests/main.test.ts": [
      'import { test } from "bun:test";',
      'const directory = process.env["AFFECTED_FIXTURES"] || "inputs";',
      'test("fixtures", async () => { await Bun.file(directory + "/selected.json").json(); });',
    ].join("\n"),
    "tests/other.test.ts": "throw new Error('excluded by suite glob');",
  });
  const { root } = repo;
  const options = {
    root,
    adapter: createBunAdapter({
      root,
      tests: ["tests/main.test.ts"],
      runtimeEnv: ["AFFECTED_FIXTURES"],
      testBoundaries: () => ["inputs/selected.json"],
      isolate: false,
    }),
  };
  expect(await runAdapterTests(options)).toMatchObject({ exitCode: 0, total: 1 });
  repo.write("inputs/other.json", '{"changed":true}');
  expect((await planAdapterRun(options)).selected).toEqual([]);

  repo.write("inputs/selected.json", "invalid JSON");
  expect(await runAdapterTests(options)).toMatchObject({
    exitCode: 1,
    wasInterrupted: true,
    diagnostic: expect.stringContaining("SyntaxError"),
  });
});

test("runs with a named Bun configuration in place of the root one", async () => {
  const repo = createFixtureRepo({
    "bunfig.toml": '[test]\npreload = ["./setup.ts"]\n',
    "plain.toml": "[test]\n",
    "setup.ts": "Object.assign(globalThis, { isPrepared: true });",
    "plain.test.ts": `import { expect, test } from "bun:test";
      test("has no setup", () => expect("isPrepared" in globalThis).toBe(false));`,
  });
  const { root } = repo;
  const options = { root, adapter: createBunAdapter({ root, config: "plain.toml" }) };
  expect(await runAdapterTests(options)).toMatchObject({ exitCode: 0, total: 1 });
  expect((await planAdapterRun(options)).selected).toEqual([]);
  repo.write("setup.ts", "Object.assign(globalThis, { isPrepared: 1 });");
  expect((await planAdapterRun(options)).selected).toEqual([]);
  repo.write("plain.toml", "[test]\nsmol = true\n");
  expect((await planAdapterRun(options)).selected).toMatchObject([{ id: "plain.test.ts" }]);

  expect(await runAdapterTests({ root, adapter: createBunAdapter({ root }) })).toMatchObject({ exitCode: 1 });
  await expect(createBunAdapter({ root, config: "missing.toml" }).discover()).rejects.toThrow(
    "Bun configuration file not found: missing.toml",
  );
});

test("disallows a Bun test root outside the project", async () => {
  const repo = createFixtureRepo({ "bunfig.toml": '[test]\nroot = "../outside"\n' });
  const adapter = createBunAdapter({ root: repo.root });
  await expect(adapter.discover()).rejects.toThrow("Bun test.root must be inside the project");
});

test("reports a legacy Bun batch through the caller's output file", async () => {
  const repo = createFixtureRepo({
    "suite.test.ts": 'import { test } from "bun:test"; test("works", () => {});',
  });
  const output = openSync(join(repo.root, "runner.log"), "w");
  expect(await runBunBatch({ root: repo.root, ids: ["suite.test.ts"], args: [], output })).toEqual({
    results: [{ id: "suite.test.ts", outcome: "passed" }],
    wasInterrupted: false,
  });
  closeSync(output);
});
