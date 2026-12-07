import { afterEach, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { createVitestAdapter } from "../createVitestAdapter";
import { planAdapterRun } from "../planAdapterRun";
import { runAdapterTests } from "../runAdapterTests";
import type { IRunnerInvocation, IRunnerProcessResult } from "../testAdapter";
import { createFixtureRepo, removeFixtureRepos } from "./helpers";

afterEach(removeFixtureRepos);

const script = (path: string) =>
  [
    'import { expect, test } from "vitest";',
    `import { value } from "../src/${path}";`,
    'test("same title", () => expect(value).toBeGreaterThan(0));',
  ].join("\n");

test("batches exact Vitest project files and tracks shared setup and leaf edits", async () => {
  const repo = createFixtureRepo({
    ".gitignore": ".cache/\nnode_modules/\n",
    "package.json": '{"type":"module"}',
    "vitest.config.ts": [
      'import { defineConfig } from "vitest/config";',
      'const project = (name: string) => ({ test: { name, include: ["tests/*.test.ts"], setupFiles: ["./shared.ts"] } });',
      'export default defineConfig({ test: { projects: [project("first"), project("second")] } });',
    ].join("\n"),
    "shared.ts": "export const marker = 1;",
    "tests/a.test.ts": script("a"),
    "tests/b.test.ts": script("b"),
    "src/a.ts": "export const value = 1;",
    "src/b.ts": "export const value = 1;",
  });
  symlinkSync(join(import.meta.dir, "../../node_modules"), join(repo.root, "node_modules"), "dir");
  const root = repo.root;
  const runs: IRunnerProcessResult[] = [];
  const records: Record<IRunnerInvocation["phase"], IRunnerProcessResult[]> = { discover: [], run: runs };
  const adapter = createVitestAdapter({
    root,
    runtime: "bun",
    async runCommand(command, { cwd, env, phase }) {
      const child = Bun.spawn([...command], { cwd, env, stdout: "pipe", stderr: "pipe" });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      const result = { exitCode, stdout, stderr };
      records[phase].push(result);
      return result;
    },
  });
  const options = { root, adapter };

  const initial = await runAdapterTests(options);
  expect(initial).toMatchObject({ total: 4, remaining: 0, exitCode: 0 });
  expect(initial.results).toHaveLength(4);
  expect((await planAdapterRun(options)).selected).toEqual([]);

  repo.write("src/a.ts", "export const value = -1;");
  const aFirst = '["first","tests/a.test.ts","forks"]';
  const aSecond = '["second","tests/a.test.ts","forks"]';
  expect((await planAdapterRun(options)).selected.map(({ id }) => id).sort()).toEqual([aFirst, aSecond]);
  expect(await adapter.run([aFirst])).toMatchObject({
    results: [{ id: aFirst, outcome: "failed" }],
    wasInterrupted: false,
  });

  expect(runs.map(({ exitCode }) => exitCode)).toEqual([0, 1]);
  expect(runs[1]?.stderr).toContain("tests/a.test.ts");

  repo.write("shared.ts", "export const marker = 2;");
  expect((await planAdapterRun(options)).selected).toHaveLength(4);
}, 60_000);

test("discovery preserves each configured Vitest browser instance", async () => {
  const repo = createFixtureRepo({
    ".gitignore": "node_modules/\n",
    "package.json": '{"type":"module"}',
    "browser.config.ts": [
      'import { defineConfig } from "vitest/config";',
      'import { playwright } from "@vitest/browser-playwright";',
      'export default defineConfig({ test: { name: "ui", include: ["tests/*.test.ts"], browser: {',
      '  enabled: true, headless: true, provider: playwright(), instances: [{ browser: "chromium" }, { browser: "webkit" }],',
      "} } });",
    ].join("\n"),
    "tests/a.test.ts": script("a"),
    "src/a.ts": "export const value = 1;",
  });
  symlinkSync(join(import.meta.dir, "../../node_modules"), join(repo.root, "node_modules"), "dir");
  const adapter = createVitestAdapter({ root: repo.root, config: "browser.config.ts" });
  const tests = await adapter.discover();
  expect(tests.map(({ id }) => id).sort()).toEqual([
    '["ui (chromium)","tests/a.test.ts","browser"]',
    '["ui (webkit)","tests/a.test.ts","browser"]',
  ]);
}, 30_000);
