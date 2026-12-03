/** Runs git with `args` and resolves to what it printed; rejects with git's own message when it fails. */
export type GitRunner = (args: readonly string[]) => Promise<string>;

/** Runs git in `root` and returns what it printed, or nothing when it failed. */
export function gitSync(root: string, args: readonly string[]): string | undefined {
  const run = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "ignore" });
  return run.exitCode === 0 ? run.stdout.toString() : undefined;
}

export function createGitRunner(root: string): GitRunner {
  return async (args) => {
    const child = Bun.spawn(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(stderr.trim() || `git ${args.join(" ")} exited with ${exitCode}`);
    }
    return stdout;
  };
}

/** The non-empty, trimmed lines of git's output. */
export function outputLines(text: string | undefined): string[] {
  return (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
