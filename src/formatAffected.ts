import type { IAffectedResult } from "./types";

const REASONS_SHOWN = 3;

function summarize(because: readonly string[]): string {
  const shown = because.slice(0, REASONS_SHOWN).join(", ");
  return because.length > REASONS_SHOWN ? `${shown} and ${because.length - REASONS_SHOWN} more` : shown;
}

/** The one line that says what a selection is: what it compared with, how many paths changed, and how many files it chose. */
export function describeAffected(result: IAffectedResult): string {
  const how = result.map
    ? `the map of ${result.map.revision.slice(0, 12)}`
    : `${result.base ?? "no base"} (${result.comparedWith.slice(0, 12)})`;
  const head = `bun-affected against ${how}: ${result.changed.length} changed path${result.changed.length === 1 ? "" : "s"}`;
  const [first] = result.everything;
  if (first) {
    const among = result.everything
      .slice(0, REASONS_SHOWN)
      .map(({ path, what }) => `${path} (${what})`)
      .join(", ");
    return `${head}, among them ${among}, so every one of the ${result.total} test files runs`;
  }
  const judgedByImports = result.fallbacks.filter(({ kind }) => kind === "path").length;
  const fallback = judgedByImports ? `; ${judgedByImports} judged by imports, not lines` : "";
  return `${head} select${result.changed.length === 1 ? "s" : ""} ${result.files.length} of ${result.total} test files${fallback}`;
}

/** The selected files, one per line, with what selected each when `withReasons` is set. */
export function formatFiles(result: IAffectedResult, withReasons: boolean): string[] {
  return result.files.map(({ file, because }) =>
    withReasons && because.length ? `${file}\t${summarize(because)}` : file,
  );
}

/** The selection as JSON: every file with the reason it was chosen, the map used and the paths left to the import graph. */
export function toJson(result: IAffectedResult): string {
  return JSON.stringify(
    {
      mode: result.mode,
      base: result.base,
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
    2,
  );
}
