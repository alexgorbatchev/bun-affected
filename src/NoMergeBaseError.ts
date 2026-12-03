/** The base ref and HEAD have no commit in common, so there is no change to compare. */
export class NoMergeBaseError extends Error {
  readonly base: string;
  /** What git said. */
  readonly reason: string;

  constructor(base: string, reason: string) {
    super(`git found no merge base of ${base} and HEAD: ${reason}`);
    this.name = "NoMergeBaseError";
    this.base = base;
    this.reason = reason;
  }
}
