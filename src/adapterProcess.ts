import type { IRunnerInvocation, IRunnerOptions, IRunnerProcessResult } from "./testAdapter";

export function runtimeDigest(keys: readonly string[] | undefined): string {
  const entries = keys
    ? [...new Set(keys)].sort().map((key) => [key, process.env[key] ?? null])
    : Object.entries(process.env).sort(([left], [right]) => left.localeCompare(right));
  return Bun.SHA256.hash(JSON.stringify(entries), "hex");
}

export async function runAdapterProcess(
  options: IRunnerOptions,
  command: readonly string[],
  invocation: IRunnerInvocation,
): Promise<IRunnerProcessResult> {
  if (options.runCommand) return options.runCommand(command, invocation);
  const child = Bun.spawn([...command], {
    cwd: invocation.cwd,
    env: invocation.env,
    signal: invocation.signal,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr, wasSignalled: child.signalCode !== null };
}
