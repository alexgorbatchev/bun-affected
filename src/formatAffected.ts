import type { IAffectedResult } from "./types";

const REASONS_SHOWN = 3;
const SHORT_SHA = 7;

function shortSha(sha: string): string {
  return sha.slice(0, SHORT_SHA);
}

/**
 * The one line that says what a selection is: `<n> of <total> test files, base <ref>@<sha>, map <sha>|none, <k> by
 * imports`. `k` counts what the import graph judged because the map could not (changed paths and test files), or every
 * selected file when no map was used.
 */
export function describeAffected(result: IAffectedResult): string {
  const base =
    result.base === null || result.baseCommit === null ? "none" : `${result.base}@${shortSha(result.baseCommit)}`;
  const map = result.map ? shortSha(result.map.revision) : "none";
  const selected = result.everything.length ? result.total : result.files.length;
  const byImports = result.map || result.mode === "hot" ? result.fallbacks.length : result.files.length;
  return `${selected} of ${result.total} test files, base ${base}, map ${map}, ${byImports} by imports`;
}

/** The selected files, one per line, with up to three reasons on the same line when `withReasons` is set. */
export function formatFiles(result: IAffectedResult, withReasons: boolean): string[] {
  const everything = result.everything.map(({ path, what }) => `${path} (${what})`);
  return result.files.map(({ file, because }) => {
    const reasons = (because.length ? because : everything).slice(0, REASONS_SHOWN);
    return withReasons && reasons.length ? `${file} (${reasons.join(", ")})` : file;
  });
}

/** The selection as JSON: every file with the reason it was chosen, the map used and the paths left to the import graph. */
export function toJson(result: IAffectedResult, isCompact = false): string {
  return JSON.stringify(
    {
      ...(isCompact ? { version: 1 } : {}),
      mode: result.mode,
      base: result.base,
      baseCommit: result.baseCommit,
      comparedWith: result.comparedWith,
      map: result.map,
      changed: result.changed,
      total: result.total,
      selected: result.files.length,
      everything: result.everything,
      deleted: result.deleted,
      fallbacks: result.fallbacks,
      files: result.files.map(({ file, because }) => ({
        file,
        reasons: because.length ? because : result.everything.map(({ path, what }) => `${path} (${what})`),
      })),
    },
    null,
    isCompact ? undefined : 2,
  );
}
