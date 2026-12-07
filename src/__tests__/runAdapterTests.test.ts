import { afterEach, expect, test } from "bun:test";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { planAdapterRun } from "../planAdapterRun";
import { runAdapterTests } from "../runAdapterTests";
import type { IAdapterRun, ITestAdapter } from "../testAdapter";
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
