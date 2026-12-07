import { Database } from "bun:sqlite";
import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { createGitRunner } from "./git";
import type { IAdapterOptions, IAdapterPlan, IDiscoveredTest, IPlannedTest } from "./testAdapter";

type PassLookup = [adapter: string, id: string];

interface IPassRow {
  fingerprint: string;
  passed: number;
}

export interface ITestSnapshot {
  id: string;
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
  const tests = await adapter.discover();
  const ids = new Set(tests.map(({ id }) => id));
  if (ids.has("") || ids.size !== tests.length) {
    throw new Error("Adapter discovery must return unique, nonempty test IDs.");
  }
  const visible = tests.some(hasScope)
    ? (await createGitRunner(root)(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]))
        .split("\0")
        .filter(Boolean)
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

  return Promise.all(
    tests.map(async (test) => {
      const scope = test.boundaries?.map((pattern) => new Bun.Glob(pattern)) ?? [];
      const declared = new Set([...adapter.sharedFiles, ...test.files].map((path) => inputPath(root, path)));
      const files = [
        ...new Set([...declared, ...visible.filter((path) => scope.some((glob) => glob.match(path)))]),
      ].sort();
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
      return { id: test.id, fingerprint, canReuse: test.files.length > 0 && !test.hasUnresolvedInputs };
    }),
  );
}

export function selectAdapterTests(options: IAdapterOptions, snapshots: readonly ITestSnapshot[]): IPlannedTest[] {
  const path = passStatePath(options);
  const db = Bun.file(path).size > 0 ? new Database(path, { readonly: true, strict: true }) : undefined;
  try {
    db?.run("PRAGMA busy_timeout = 5000");
    const hasTable = db?.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'passes'").get();
    const lookup = hasTable
      ? db?.query<IPassRow, PassLookup>("SELECT fingerprint, passed FROM passes WHERE adapter = ? AND id = ?")
      : undefined;
    const selected: IPlannedTest[] = [];
    for (const snapshot of snapshots) {
      const previous = lookup?.get(options.adapter.key, snapshot.id);
      if (!snapshot.canReuse) {
        selected.push({ id: snapshot.id, reason: "unresolved-inputs" });
      } else if (!previous?.passed) {
        selected.push({ id: snapshot.id, reason: "no-pass" });
      } else if (previous.fingerprint !== snapshot.fingerprint) {
        selected.push({ id: snapshot.id, reason: "inputs-changed" });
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
