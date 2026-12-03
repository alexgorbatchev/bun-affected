import { isTestFile } from "./pathKinds";
import type { IModuleFacts } from "./types";

/**
 * Whether the module at `path` can run code where coverage does not see it: in another process, or, for a test or a
 * test helper (a file in an `__tests__` folder), in a worker. Production code that constructs a `Worker` is given a
 * stand-in by its tests.
 */
export function runsUnseen(path: string, facts: IModuleFacts): boolean {
  const isTestCode = isTestFile(path) || path.split("/").includes("__tests__");
  return facts.startsProcess || (isTestCode && facts.startsWorker);
}
