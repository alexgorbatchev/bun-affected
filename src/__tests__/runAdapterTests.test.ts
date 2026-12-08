import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { planAdapterRun, snapshotAdapterTests } from "../planAdapterRun";
import { runAdapterTests } from "../runAdapterTests";
import type { IAdapterOptions, IAdapterRun, ITestAdapter } from "../testAdapter";
import { createFixtureRepo, removeFixtureRepos } from "./helpers";

afterEach(removeFixtureRepos);

function createRunFixture() {
  const repo = createFixtureRepo({
    "a.ts": "a",
    "b.ts": "b",
    "config.ts": "shared",
    "fixtures/old.json": "{}",
    ".gitignore": ".cache/\n",
  });
  const batches: string[][] = [];
  const adapter: ITestAdapter = {
    key: "fixture",
    runtimeKey: "runner/1",
    sharedFiles: ["config.ts"],
    discover: async () => [
      { id: "a", files: ["a.ts"], boundaries: ["fixtures/**/*.json"] },
      { id: "b", files: ["b.ts"] },
    ],
    run: async (ids): Promise<IAdapterRun> => {
      batches.push([...ids]);
      return { results: ids.map((id) => ({ id, outcome: "passed" })) };
    },
  };
  return { repo, batches, adapter, root: repo.root };
}

test("cold selection is read-only and a normal run records the exact batch", async () => {
  const fixture = createRunFixture();
  expect(await planAdapterRun(fixture)).toEqual({
    selected: [
      { id: "a", reason: "no-pass" },
      { id: "b", reason: "no-pass" },
    ],
    total: 2,
  });
  expect(await Bun.file(join(fixture.root, ".cache/bun-affected/passes.sqlite")).exists()).toBe(false);
  expect((await runAdapterTests(fixture)).exitCode).toBe(0);
  expect((await runAdapterTests(fixture)).selected).toEqual([]);
  expect(fixture.batches).toEqual([["a", "b"]]);
});

test("runs a directed retry even when another attempt already recorded a pass", async () => {
  const fixture = createRunFixture();
  await runAdapterTests(fixture);
  const retry: IAdapterOptions = {
    ...fixture,
    includeTest: ({ id }) => id === "a",
    shouldRerun: true,
  };
  expect(await runAdapterTests(retry)).toMatchObject({
    selected: [{ id: "a", reason: "retry" }],
    remaining: 0,
    exitCode: 0,
  });
  expect(fixture.batches).toEqual([["a", "b"], ["a"]]);
  expect((await planAdapterRun(fixture)).selected).toEqual([]);
});

test("invalidates changed, added, renamed and deleted inputs and keeps compatible passes across a rebase", async () => {
  const fixture = createRunFixture();
  await runAdapterTests(fixture);
  fixture.repo.write("fixtures/new.json", "{}");
  expect((await planAdapterRun(fixture)).selected).toEqual([{ id: "a", reason: "inputs-changed" }]);
  fixture.repo.remove("fixtures/old.json");
  await runAdapterTests(fixture);
  fixture.repo.commit("rename fixture");
  expect((await planAdapterRun(fixture)).selected).toEqual([]);
  fixture.repo.git("checkout", "-qb", "other", "HEAD^");
  fixture.repo.write("unrelated.md", "new base");
  fixture.repo.commit("unrelated");
  fixture.repo.git("rebase", "other", "main");
  expect((await planAdapterRun(fixture)).selected).toEqual([]);
  fixture.repo.write("config.ts", "new setup");
  expect((await planAdapterRun(fixture)).selected).toEqual([
    { id: "a", reason: "inputs-changed" },
    { id: "b", reason: "inputs-changed" },
  ]);
});

test("retries missing results and never reuses results from an interrupted batch", async () => {
  const fixture = createRunFixture();
  fixture.adapter.run = async () => ({ results: [{ id: "a", outcome: "passed" }] });
  expect(await runAdapterTests(fixture)).toMatchObject({ remaining: 1, exitCode: 2 });
  expect((await planAdapterRun(fixture)).selected).toEqual([{ id: "b", reason: "no-pass" }]);
  fixture.adapter.run = async () => ({ results: [{ id: "b", outcome: "passed" }], wasInterrupted: true });
  expect(await runAdapterTests(fixture)).toMatchObject({ remaining: 1, exitCode: 2 });
  fixture.adapter.run = async () => ({ results: [{ id: "b", outcome: "failed" }] });
  expect(await runAdapterTests(fixture)).toMatchObject({ remaining: 0, exitCode: 1 });
  expect((await planAdapterRun(fixture)).selected).toEqual([{ id: "b", reason: "no-pass" }]);
});

test("keeps uncertain inputs and inputs edited during the run eligible", async () => {
  const fixture = createRunFixture();
  fixture.adapter.discover = async () => [
    { id: "a", files: ["a.ts"] },
    { id: "b", files: ["b.ts"], hasUnresolvedInputs: true },
  ];
  fixture.adapter.run = async () => {
    fixture.repo.write("a.ts", "changed while executing");
    return {
      results: [
        { id: "a", outcome: "passed" },
        { id: "b", outcome: "passed" },
      ],
    };
  };
  expect(await runAdapterTests(fixture)).toMatchObject({ remaining: 1, exitCode: 2 });
  expect((await planAdapterRun(fixture)).selected).toEqual([
    { id: "a", reason: "no-pass" },
    { id: "b", reason: "unresolved-inputs" },
  ]);
});

test("limits batches and preserves a fully reported pass when a supervised round stops", async () => {
  const fixture = createRunFixture();
  fixture.adapter.run = async (ids) => ({
    results: ids.map((id) => ({ id, outcome: "passed", durationMs: 42 })),
    canReusePartialPasses: true,
    wasInterrupted: true,
  });
  const partial = await runAdapterTests({
    ...fixture,
    selectBatch: (selected) => selected.slice(0, 1).map(({ id }) => id),
  });
  expect(partial).toMatchObject({ remaining: 1, exitCode: 2, wasInterrupted: true });
  expect((await planAdapterRun(fixture)).selected.map(({ id }) => id)).toEqual(["b"]);

  fixture.repo.write("a.ts", "new");
  expect((await planAdapterRun(fixture)).selected[0]).toMatchObject({ id: "a", durationMs: 42 });
  expect((await planAdapterRun({ ...fixture, includeTest: ({ id }) => id === "b" })).total).toBe(1);
});

test("uses the consumer's runtime inventory without relying on Git metadata", async () => {
  const fixture = createRunFixture();
  renameSync(join(fixture.root, ".git"), join(fixture.root, "saved-metadata"));
  const options = { ...fixture, visibleFiles: async () => ["fixtures/old.json"] };
  await runAdapterTests(options);
  fixture.repo.remove("fixtures/old.json");
  expect((await planAdapterRun(options)).selected).toEqual([{ id: "a", reason: "inputs-changed" }]);
});

test("reuses passes when worktrees alternate input versions", async () => {
  const first = createRunFixture();
  const second = createRunFixture();
  const statePath = join(first.root, ".cache/bun-affected/passes.sqlite");
  second.repo.write("a.ts", "branch two");
  await runAdapterTests(first);
  await runAdapterTests({ ...second, statePath });
  expect((await planAdapterRun(first)).selected).toEqual([]);
  expect(first.batches).toEqual([["a", "b"]]);
  expect(second.batches).toEqual([["a"]]);
});

test("keeps exact passes from the legacy store alongside newer input versions", async () => {
  const fixture = createRunFixture();
  const statePath = join(fixture.root, "legacy.sqlite");
  const options = { ...fixture, statePath };
  const snapshots = await snapshotAdapterTests(options);
  const db = new Database(statePath, { strict: true });
  try {
    db.run(`CREATE TABLE passes (
      adapter TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      attempt TEXT NOT NULL, passed INTEGER NOT NULL, PRIMARY KEY (adapter, id)
    )`);
    for (const { id, fingerprint } of snapshots) {
      db.run("INSERT INTO passes VALUES (?, ?, ?, ?, 1)", [fixture.adapter.key, id, fingerprint, Bun.randomUUIDv7()]);
    }
    expect((await planAdapterRun(options)).selected).toEqual([]);
    fixture.repo.write("a.ts", "new input");
    expect((await runAdapterTests(options)).exitCode).toBe(0);
    fixture.repo.write("a.ts", "a");
    expect((await planAdapterRun(options)).selected).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS count FROM passes").get()).toEqual({ count: 2 });
  } finally {
    db.close();
  }
});

test("an earlier pass cannot supersede a later failure for the same inputs", async () => {
  const fixture = createRunFixture();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const options: IAdapterOptions = { ...fixture, includeTest: ({ id }) => id === "a" };
  const stale = runAdapterTests({
    ...options,
    adapter: {
      ...fixture.adapter,
      async run() {
        started.resolve();
        await finish.promise;
        return { results: [{ id: "a", outcome: "passed" }] };
      },
    },
  });
  try {
    await started.promise;
    fixture.adapter.run = async () => ({ results: [{ id: "a", outcome: "failed" }] });
    expect((await runAdapterTests(options)).exitCode).toBe(1);
  } finally {
    finish.resolve();
    await stale;
  }
  expect((await planAdapterRun(options)).selected).toEqual([{ id: "a", reason: "no-pass" }]);
});

test("concurrent worktrees can both record versions of the same test", async () => {
  const first = createRunFixture();
  const second = createRunFixture();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const statePath = join(first.root, "parallel.sqlite");
  second.repo.write("a.ts", "branch two");
  const runFirst = runAdapterTests({
    ...first,
    statePath,
    adapter: {
      ...first.adapter,
      async run(ids, signal) {
        started.resolve();
        await finish.promise;
        return first.adapter.run(ids, signal);
      },
    },
  });
  try {
    await started.promise;
    expect((await runAdapterTests({ ...second, statePath })).exitCode).toBe(0);
  } finally {
    finish.resolve();
    await runFirst;
  }
  expect((await planAdapterRun({ ...first, statePath })).selected).toEqual([]);
  expect((await planAdapterRun({ ...second, statePath })).selected).toEqual([]);
});

test("keeps recent versions without allowing the pass history to grow indefinitely", async () => {
  const fixture = createRunFixture();
  const options: IAdapterOptions = { ...fixture, includeTest: ({ id }) => id === "a" };
  for (let index = 0; index < 9; index++) {
    fixture.repo.write("a.ts", String(index));
    expect((await runAdapterTests(options)).exitCode).toBe(0);
  }
  fixture.repo.write("a.ts", "1");
  expect((await planAdapterRun(options)).selected).toEqual([]);
  fixture.repo.write("a.ts", "0");
  expect((await planAdapterRun(options)).selected).toEqual([{ id: "a", reason: "inputs-changed" }]);
});
