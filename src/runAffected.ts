import { loadConfig } from "./loadConfig";
import { selectAffected, type ISelectAffectedOptions } from "./selectAffected";
import type { IAffectedResult } from "./types";

export interface IRunAffectedOptions extends ISelectAffectedOptions {
  /** Arguments passed on to `bun test`, before the selected files. */
  testArgs?: readonly string[];
  /** Keep the output of `bun test` from reaching this process's output. Its exit code is still returned. */
  isQuiet?: boolean;
  /** Called with the selection before `bun test` starts, or instead of it when nothing is selected. */
  onSelected?: (result: IAffectedResult) => void;
}

export interface IAffectedRun {
  result: IAffectedResult;
  /** The exit code of `bun test`; nothing when no test file was selected and it did not run. */
  exitCode?: number;
}

/** The `bun test` command line for the selected files: explicit paths, so a name cannot match another file. */
export function bunTestArgs(result: IAffectedResult, testArgs: readonly string[] = []): string[] {
  return ["test", ...testArgs, ...result.files.map(({ file }) => `./${file}`)];
}

/** Selects the affected test files and runs them with `bun test`. Runs nothing when none is selected. */
export async function runAffected(options: IRunAffectedOptions): Promise<IAffectedRun> {
  const config = options.config ?? (await loadConfig(options.root));
  const result = await selectAffected({ ...options, config });
  options.onSelected?.(result);
  if (result.files.length === 0) {
    return { result };
  }
  const output = options.isQuiet ? "ignore" : "inherit";
  const command = config.runner
    ? [...config.runner.run, ...(options.testArgs ?? []), ...result.files.map(({ file }) => `./${file}`)]
    : [process.execPath, ...bunTestArgs(result, options.testArgs)];
  const child = Bun.spawn(command, {
    cwd: options.root,
    stdin: output,
    stdout: output,
    stderr: output,
  });
  return { result, exitCode: await child.exited };
}
