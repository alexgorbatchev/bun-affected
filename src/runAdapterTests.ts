import { Database } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { hasPassDuration, passStatePath, selectAdapterTests, snapshotAdapterTests } from "./planAdapterRun";
import type { IAdapterRunOptions, IAdapterRunResult, ITestResult } from "./testAdapter";

export async function runAdapterTests(options: IAdapterRunOptions): Promise<IAdapterRunResult> {
  const { adapter } = options;
  const snapshots = await snapshotAdapterTests(options);
  const selected = selectAdapterTests(options, snapshots);
  const plan = { selected, total: snapshots.length };
  if (!selected.length) {
    return { ...plan, results: [], remaining: 0, exitCode: 0 };
  }

  const selectedIds = new Set(selected.map(({ id }) => id));
  const batch = options.selectBatch?.(selected) ?? [...selectedIds];
  const requested = new Set(batch);
  if (!requested.size || requested.size !== batch.length || batch.some((id) => !selectedIds.has(id))) {
    throw new Error("A batch must contain unique IDs from the affected selection.");
  }
  const statePath = passStatePath(options);
  await mkdir(dirname(statePath), { recursive: true });
  const db = new Database(statePath, { strict: true });
  try {
    db.run("PRAGMA busy_timeout = 5000");
    db.run(`CREATE TABLE IF NOT EXISTS passes (
      adapter TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      attempt TEXT NOT NULL, passed INTEGER NOT NULL, duration_ms INTEGER, PRIMARY KEY (adapter, id)
    )`);

    db.transaction(() => {
      if (!hasPassDuration(db)) db.run("ALTER TABLE passes ADD COLUMN duration_ms INTEGER");
    }).immediate();
    const attempt = Bun.randomUUIDv7();
    const pending = db.prepare(`INSERT INTO passes (adapter, id, fingerprint, attempt, passed) VALUES (?, ?, ?, ?, 0)
      ON CONFLICT (adapter, id) DO UPDATE SET fingerprint = excluded.fingerprint, attempt = excluded.attempt, passed = 0`);
    db.transaction(() => {
      for (const snapshot of snapshots) {
        if (requested.has(snapshot.id)) {
          pending.run(adapter.key, snapshot.id, snapshot.fingerprint, attempt);
        }
      }
    })();

    const run = await adapter.run(batch, options.signal);
    const reported = new Map<string, ITestResult>();
    for (const result of run.results) {
      if (!requested.has(result.id) || reported.has(result.id)) {
        throw new Error(`Unexpected or duplicate adapter result: ${result.id}`);
      }
      reported.set(result.id, result);
    }

    const current = new Map(
      (run.wasInterrupted && !run.canReusePartialPasses ? [] : await snapshotAdapterTests(options)).map((snapshot) => [
        snapshot.id,
        snapshot,
      ]),
    );
    const save = db.prepare(
      "UPDATE passes SET passed = 1, duration_ms = ? WHERE adapter = ? AND id = ? AND attempt = ?",
    );
    const validPasses = new Set<string>();
    db.transaction(() => {
      for (const before of snapshots) {
        const after = current.get(before.id);
        const result = reported.get(before.id);
        if (result?.outcome !== "passed" || after?.fingerprint !== before.fingerprint) {
          continue;
        }
        validPasses.add(before.id);
        if (before.canReuse && after.canReuse) {
          save.run(result.durationMs ?? null, adapter.key, before.id, attempt);
        }
      }
    })();

    const results = [...reported.values()];
    const failed = results.filter(({ outcome }) => outcome === "failed").length;
    const remaining = selected.length - validPasses.size - failed;
    return {
      ...plan,
      results,
      remaining,
      exitCode: failed ? 1 : remaining ? 2 : 0,
      ...(run.diagnostic ? { diagnostic: run.diagnostic } : {}),
      ...(run.wasInterrupted ? { wasInterrupted: true } : {}),
    };
  } finally {
    db.close();
  }
}
