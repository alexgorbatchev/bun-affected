import { Database } from "bun:sqlite";
import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { createGitRunner } from "./git";
import type { IAdapterOptions, IAdapterPlan, IDiscoveredTest, IPlannedTest } from "./testAdapter";

type PassLookup = [adapter: string, id: string];

interface IPassColumn {
  name: string;
}

function hasPassDuration(db: Database): boolean {
  return db
    .query<IPassColumn, never[]>("PRAGMA table_info(passes)")
    .all()
    .some(({ name }) => name === "duration_ms");
}

interface IPassRow {
  fingerprint: string;
  attempt: string;
  passed: number;
  duration_ms?: number;
}

export interface ITestSnapshot {
  id: string;
  file?: string;
  title?: string;
  name?: string;
  fingerprint: string;
  canReuse: boolean;
}

export function passStatePath(options: IAdapterOptions): string {
  return resolve(options.root, options.statePath ?? ".cache/bun-affected/passes.sqlite");
}

function inputPath(root: string, path: string): string {
  const local = relative(root, resolve(root, path));
  if (!local || isAbsolute(local) || local === ".." || local.startsWith("../")) {
    throw new Error(`Test input must be a file inside the project: ${path}`);
  }
  return local;
}

async function fileDigest(path: string): Promise<string> {
  try {
    const metadata = await stat(path);
    if (!metadata.isFile()) {
      throw new Error(`Test input is not a regular file: ${path}`);
    }
    const bytes = await Bun.file(path).arrayBuffer();
    return `${metadata.mode}:${Bun.SHA256.hash(bytes, "hex")}`;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return "missing";
    }
    throw error;
  }
}

function hasScope(test: IDiscoveredTest): boolean {
  return (test.boundaries?.length ?? 0) > 0;
}

export async function snapshotAdapterTests(options: IAdapterOptions): Promise<ITestSnapshot[]> {
  const { adapter, root } = options;
  const runtimeKey = adapter.runtimeKey;
  const tests = (await adapter.discover()).filter((test) => options.includeTest?.(test) ?? true);
  const ids = new Set(tests.map(({ id }) => id));
  if (ids.has("") || ids.size !== tests.length) {
    throw new Error("Adapter discovery must return unique, nonempty test IDs.");
  }
  const visible = tests.some(hasScope)
    ? await (options.visibleFiles?.() ??
        createGitRunner(root)(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).then((output) =>
          output.split("\0").filter(Boolean),
        ))
    : [];
  const digests = new Map<string, Promise<string>>();
  const digest = (path: string): Promise<string> => {
    const previous = digests.get(path);
    if (previous) {
      return previous;
    }
    const reading = fileDigest(resolve(root, path));
    digests.set(path, reading);
    return reading;
  };

  const matchedScopes = new Map<string, readonly string[]>();
  const matchScope = (patterns: readonly string[]) => {
    const key = JSON.stringify(patterns);
    const previous = matchedScopes.get(key);
    if (previous) return previous;
    const globs = patterns.map((pattern) => new Bun.Glob(pattern));
    const matched = visible.filter((path) => globs.some((glob) => glob.match(path)));
    matchedScopes.set(key, matched);
    return matched;
  };

  return Promise.all(
    tests.map(async (test) => {
      const scope = test.boundaries?.length ? matchScope(test.boundaries) : [];
      const declared = new Set([...adapter.sharedFiles, ...test.files].map((path) => inputPath(root, path)));
      const files = [...new Set([...declared, ...scope])].sort();
      const observed = await Promise.all(files.map(async (path) => ({ path, digest: await digest(path) })));
      const inputs = observed
        .filter(({ path, digest }) => digest !== "missing" || declared.has(path))
        .map(({ path, digest }) => [path, digest]);
      const fingerprint = Bun.SHA256.hash(
        JSON.stringify([
          runtimeKey,
          test.boundaries ?? [],
          inputs,
          ...(test.runtimeKey === undefined ? [] : [test.runtimeKey]),
        ]),
        "hex",
      );
      return {
        id: test.id,
        file: test.file,
        title: test.title,
        name: test.name,
        fingerprint,
        canReuse: test.files.length > 0 && !test.hasUnresolvedInputs,
      };
    }),
  );
}

export function selectAdapterTests(options: IAdapterOptions, snapshots: readonly ITestSnapshot[]): IPlannedTest[] {
  const path = passStatePath(options);
  const db = Bun.file(path).size > 0 ? new Database(path, { readonly: true, strict: true }) : undefined;
  try {
    db?.run("PRAGMA busy_timeout = 5000");
    const tables = new Set(
      db
        ?.query<IPassColumn, never[]>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('passes', 'pass_versions')",
        )
        .all()
        .map(({ name }) => name),
    );
    const history = tables.has("pass_versions")
      ? db?.query<IPassRow, PassLookup>(
          "SELECT fingerprint, attempt, passed, duration_ms FROM pass_versions WHERE adapter = ? AND id = ?",
        )
      : undefined;
    const legacy =
      db && tables.has("passes")
        ? db.query<IPassRow, PassLookup>(
            `SELECT fingerprint, attempt, passed${hasPassDuration(db) ? ", duration_ms" : ""}
          FROM passes WHERE adapter = ? AND id = ?`,
          )
        : undefined;
    const selected: IPlannedTest[] = [];
    for (const snapshot of snapshots) {
      const versions = history?.all(options.adapter.key, snapshot.id) ?? [];
      const legacyEntry = legacy?.get(options.adapter.key, snapshot.id);
      if (legacyEntry) versions.push(legacyEntry);
      versions.sort((left, right) => right.attempt.localeCompare(left.attempt));
      const matching = versions.find(({ fingerprint }) => fingerprint === snapshot.fingerprint);
      if (snapshot.canReuse && matching?.passed && !options.shouldRerun) continue;
      const duration =
        matching?.duration_ms ?? versions.find(({ duration_ms }) => typeof duration_ms === "number")?.duration_ms;
      const info = {
        id: snapshot.id,
        ...(snapshot.file ? { file: snapshot.file } : {}),
        ...(snapshot.title ? { title: snapshot.title } : {}),
        ...(snapshot.name ? { name: snapshot.name } : {}),
        ...(duration === undefined || duration === null ? {} : { durationMs: duration }),
      };
      if (!snapshot.canReuse) {
        selected.push({ ...info, reason: "unresolved-inputs" });
      } else if (options.shouldRerun) {
        selected.push({ ...info, reason: "retry" });
      } else {
        selected.push({ ...info, reason: matching || !versions[0]?.passed ? "no-pass" : "inputs-changed" });
      }
    }
    return selected;
  } finally {
    db?.close();
  }
}

export async function planAdapterRun(options: IAdapterOptions): Promise<IAdapterPlan> {
  const snapshots = await snapshotAdapterTests(options);
  return { selected: selectAdapterTests(options, snapshots), total: snapshots.length };
}
