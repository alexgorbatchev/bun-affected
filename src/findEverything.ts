import { isScript, matchesPath } from "./pathKinds";
import type { IEverythingPath, IEverythingRule } from "./types";

/**
 * What the first rule that matches `path` says it is, or nothing when no rule selects every test file for it. With
 * `hot`, a script that a `scriptsByLines` rule matches is judged by its lines instead, and a match that is not a
 * script is reported as the rule's `otherReason`.
 */
export function findEverything(
  rules: readonly IEverythingRule[],
  path: string,
  hot: boolean,
): IEverythingPath | undefined {
  for (const rule of rules) {
    if (!matchesPath(path, rule.match)) {
      continue;
    }
    if (hot && rule.scriptsByLines) {
      if (isScript(path)) {
        continue;
      }
      return { path, what: rule.otherReason ?? rule.reason };
    }
    return { path, what: rule.reason };
  }
  return undefined;
}
