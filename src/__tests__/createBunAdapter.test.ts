import { afterEach, expect, test } from "bun:test";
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
  expect((await planAdapterRun(options)).selected).toEqual([{ id: "tests/a&b.test.ts", reason: "inputs-changed" }]);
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
