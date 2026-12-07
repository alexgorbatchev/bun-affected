import { type GitRunner } from "./git";
import { NoMergeBaseError } from "./NoMergeBaseError";
import type { IChangedPaths } from "./types";

/**
 * The merge base of `base` and HEAD, and every path that differs from it in the working tree: committed, uncommitted
 * and untracked ones. Paths a rename touched are listed by both names. Rejects with a {@link NoMergeBaseError} when
 * the two share no history.
 */
export async function changedPaths(git: GitRunner, base: string): Promise<IChangedPaths> {
  const mergeBase = await git(["merge-base", base, "HEAD"]).catch((error: Error) => {
    throw new NoMergeBaseError(base, error.message);
  });
  const commit = mergeBase.trim();
  const differ = (await git(["diff", "--name-only", "--no-renames", "-z", commit])).split("\0").filter(Boolean);
  const untracked = (await git(["ls-files", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean);
  return { base, commit, paths: [...new Set([...differ, ...untracked])].sort() };
}
