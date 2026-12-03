import { isTestFile } from "./pathKinds";

const STARTS_PROCESS =
  /\bBun\s*\.\s*(?:spawn|spawnSync|\$)|\bchild_process\b|\bworker_threads\b|\bnode:(?:vm|cluster)\b/;
const STARTS_WORKER = /\bnew\s+Worker\b/;

/**
 * Whether the module at `path` can run code where coverage does not see it: in another process, or, for a test or a
 * test helper (a file in an `__tests__` folder), in a worker. Production code that names `Worker` is given a stand-in
 * by its tests.
 */
export function runsUnseen(path: string, text: string): boolean {
  const isTestCode = isTestFile(path) || path.split("/").includes("__tests__");
  return STARTS_PROCESS.test(text) || (isTestCode && STARTS_WORKER.test(text));
}

/**
 * Whether a test file lists a folder (`readdir`, a glob) and reads where it is itself (`import.meta.dir`, the working
 * directory), so that the folder can be one of the project. What it finds there is its input by a name neither the
 * import graph nor the coverage holds, such as a test that reads every source for an import it forbids. A test that
 * lists only folders it made itself has no need of its own place.
 */
export function listsFolders(text: string): boolean {
  const lists = /\b(?:readdirSync|readdir|Glob)\s*\(/.test(text);
  const readsOwnPlace =
    /\bimport\s*\.\s*meta\s*\.\s*(?:dir|dirname|url|path|filename)\b|\bprocess\s*\.\s*cwd\s*\(|\b__dirname\b/.test(
      text,
    );
  return lists && readsOwnPlace;
}
