import { outputLines, type GitRunner } from "./git";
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
  const differ = outputLines(await git(["diff", "--name-only", "--no-renames", commit]));
  const untracked = outputLines(await git(["ls-files", "--others", "--exclude-standard"]));
  return { base, commit, paths: [...new Set([...differ, ...untracked])].sort() };
}
