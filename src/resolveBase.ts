import { DEFAULT_BASE_REFS } from "./constants";
import { gitSync } from "./git";
import type { IResolvedConfig } from "./types";

/**
 * The ref a change is compared with, or nothing when git has none. An explicit ref, or the configured one, is the only
 * candidate. Without either, the first of `origin/main` and `origin/master` that exists is the base.
 */
export function findBase(config: IResolvedConfig, explicit?: string): string | undefined {
  const named = explicit ?? config.base;
  const candidates = named === undefined ? DEFAULT_BASE_REFS : [named];
  return candidates.find((ref) => gitSync(config.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]));
}

/** Like {@link findBase}, but a missing ref is an error that names the refs tried. */
export function resolveBase(config: IResolvedConfig, explicit?: string): string {
  const found = findBase(config, explicit);
  if (found === undefined) {
    const named = explicit ?? config.base;
    const tried = named === undefined ? DEFAULT_BASE_REFS.join(", ") : named;
    throw new Error(`no base to compare with: git has none of ${tried} (pass --base <ref>)`);
  }
  return found;
}
