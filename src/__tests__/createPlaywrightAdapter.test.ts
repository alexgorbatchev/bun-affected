import { afterEach, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { createPlaywrightAdapter } from "../createPlaywrightAdapter";
import { planAdapterRun } from "../planAdapterRun";
import { runAdapterTests } from "../runAdapterTests";
import { createFixtureRepo, removeFixtureRepos } from "./helpers";

afterEach(removeFixtureRepos);

const script = (path: string) =>
  [
    'import { expect, test } from "@playwright/test";',
    `import { value } from "../src/${path}";`,
    'test("same title", () => expect(value).toBeGreaterThan(0));',
  ].join("\n");

test("batches exact Playwright IDs across duplicate titles and tracks shared and scoped runtime inputs", async () => {
  const repo = createFixtureRepo({
    ".gitignore": ".cache/\nnode_modules/\ntest-results/\n",
    "package.json": "{}",
    "playwright.config.ts": [
      'import { defineConfig } from "@playwright/test";',
      'import { timeout } from "./settings";',
      'export default defineConfig({ timeout, testDir: "./specs", projects: [{ name: "chromium" }, { name: "webkit" }] });',
    ].join("\n"),
    "settings.ts": "export const timeout = 10000;",
    "specs/a.spec.ts": script("a"),
    "specs/b.spec.ts": script("b"),
    "src/a.ts": "export const value = 1;",
    "src/b.ts": "export const value = 1;",
    "app-chromium/page.ts": "export const page = 1;",
  });
  symlinkSync(join(import.meta.dir, "../../node_modules"), join(repo.root, "node_modules"), "dir");
  const root = repo.root;
  const adapter = createPlaywrightAdapter({ root, projectBoundaries: { chromium: ["app-chromium/**"] } });
  const options = { root, adapter };
  const aChromium = '["chromium","specs/a.spec.ts","same title"]';
  const aWebKit = '["webkit","specs/a.spec.ts","same title"]';
  const bChromium = '["chromium","specs/b.spec.ts","same title"]';
  const bWebKit = '["webkit","specs/b.spec.ts","same title"]';

  const initial = await runAdapterTests(options);
  expect(initial).toMatchObject({ total: 4, remaining: 0, exitCode: 0 });
  expect(initial.results.map(({ id }) => id).sort()).toEqual([aChromium, aWebKit, bChromium, bWebKit].sort());
  expect((await planAdapterRun(options)).selected).toEqual([]);

  repo.write("src/a.ts", "export const value = -1;");
  expect((await planAdapterRun(options)).selected.map(({ id }) => id).sort()).toEqual([aChromium, aWebKit]);
  expect(await adapter.run([aChromium])).toMatchObject({
    results: [{ id: aChromium, outcome: "failed" }],
    wasInterrupted: false,
  });
  const failure = await runAdapterTests(options);
  expect(failure.exitCode).toBe(1);
  expect(failure.results.map(({ id, outcome }) => [id, outcome]).sort()).toEqual([
    [aChromium, "failed"],
    [aWebKit, "failed"],
  ]);
  repo.write("src/a.ts", "export const value = 2;");
  expect((await runAdapterTests(options)).exitCode).toBe(0);

  repo.write("app-chromium/page.ts", "export const page = 2;");
  expect((await planAdapterRun(options)).selected.map(({ id }) => id).sort()).toEqual([aChromium, bChromium]);

  repo.write("settings.ts", "export const timeout = 20000;");
  expect((await planAdapterRun(options)).selected).toHaveLength(4);
}, 60_000);

test("keeps tests with a web server and no runtime declaration eligible", async () => {
  const repo = createFixtureRepo({
    ".gitignore": ".cache/\nnode_modules/\n",
    "package.json": "{}",
    "playwright.config.ts": [
      'import { defineConfig } from "@playwright/test";',
      'export default defineConfig({ testDir: "./specs", webServer: [{ command: "node server.js", port: 9325 }] });',
    ].join("\n"),
    "specs/a.spec.ts": script("a"),
    "src/a.ts": "export const value = 1;",
  });
  symlinkSync(join(import.meta.dir, "../../node_modules"), join(repo.root, "node_modules"), "dir");
  const root = repo.root;
  const adapter = createPlaywrightAdapter({ root });
  const plan = await planAdapterRun({ root, adapter });
  expect(plan.selected).toMatchObject([
    {
      id: '["","specs/a.spec.ts","same title"]',
      file: "specs/a.spec.ts",
      title: "same title",
      reason: "unresolved-inputs",
    },
  ]);
});

test("discovers Bun specs with a placeholder URL and supervises exact scopes with a different run URL", async () => {
  const repo = createFixtureRepo({
    ".gitignore": ".cache/\nnode_modules/\ntest-results/\n",
    "package.json": "{}",
    "playwright.config.ts": [
      'import { defineConfig } from "@playwright/test";',
      'if (!process.env.AFFECTED_TEST_URL) throw new Error("Missing test URL");',
      'export default defineConfig({ testDir: "./specs", use: { baseURL: process.env.AFFECTED_TEST_URL } });',
    ].join("\n"),
    "specs/a.spec.ts": [
      'import { expect, test } from "@playwright/test";',
      'import fixture from "./fixture.json";',
      'test("alpha", ({ baseURL }) => expect(baseURL).toBe(fixture.url));',
      'test("beta", ({ baseURL }) => expect(baseURL).toBe(fixture.url));',
    ].join("\n"),
    "specs/fixture.json": '{"url":"http://127.0.0.1:12345"}',
    "app/alpha.ts": "export const alpha = 1;",
    "app/beta.ts": "export const beta = 1;",
  });
  symlinkSync(join(import.meta.dir, "../../node_modules"), join(repo.root, "node_modules"), "dir");
  const root = repo.root;
  const phases: string[] = [];
  const urls = { discover: "http://127.0.0.1:1", run: "http://127.0.0.1:12345" };
  const adapter = createPlaywrightAdapter({
    root,
    runtime: "bun",
    discoveryEnv: { AFFECTED_TEST_URL: "http://127.0.0.1:1" },
    runtimeEnv: [],
    testBoundaries: ({ titles }) => [`app/${titles[0]}.ts`],
    async runCommand(command, { phase, cwd, env, signal }) {
      phases.push(phase);
      const child = Bun.spawn([...command], {
        cwd,
        env: { ...env, AFFECTED_TEST_URL: urls[phase] },
        signal,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { exitCode, stdout, stderr };
    },
  });
  const options = { root, adapter };
  expect(await runAdapterTests(options)).toMatchObject({ remaining: 0, exitCode: 0, total: 2 });
  expect(phases).toEqual(["discover", "run", "discover"]);
  repo.write("app/alpha.ts", "export const alpha = 2;");
  expect((await planAdapterRun(options)).selected).toMatchObject([{ file: "specs/a.spec.ts", title: "alpha" }]);
}, 30_000);
