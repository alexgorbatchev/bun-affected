import { EMPTY_TEST_INPUTS } from "./constants";
import { findEverything } from "./findEverything";
import type { IEverythingRule, ISelection, ITestInputs } from "./types";

export interface ISelectByImportsOptions {
  changed: readonly string[];
  tests: readonly string[];
  /** Gives each test's graph. */
  inputs: (test: string) => Promise<ITestInputs>;
  /** Whether a path is in the working tree now. */
  exists: (path: string) => boolean;
  everything: readonly IEverythingRule[];
  shouldRunAllOnChange?: boolean;
}

const UNRESOLVED = "a module that cannot be found";

/**
 * The tests of `tests` that `changed` can affect: those whose module graph reaches a changed path, either through the
 * modules they load or through the files their open modules name. A change that matches an `everything` rule selects
 * every test. A changed path that no longer exists is in no graph: it selects every test with a module that cannot be
 * found, as well as the tests that named it.
 */
export async function selectByImports(options: ISelectByImportsOptions): Promise<ISelection> {
  const changed = [...new Set(options.changed.filter(Boolean))].sort();
  const everything = changed.flatMap((path) => findEverything(options.everything, path, false) ?? []);
  const deleted = changed.filter((path) => !options.exists(path));
  if (!everything.length && options.shouldRunAllOnChange) {
    everything.push(...changed.map((path) => ({ path, what: "no runtime coverage for the external suite" })));
  }
  if (everything.length) {
    return { everything, files: options.tests.map((file) => ({ file, because: [] })), deleted };
  }
  const graphs = await Promise.all(options.tests.map(options.inputs));
  const files = options.tests.flatMap((file, at) => {
    const inputs = graphs[at] ?? EMPTY_TEST_INPUTS;
    const reached = new Set([...inputs.modules, ...inputs.named]);
    const because = changed.filter((path) => reached.has(path));
    if (deleted.length && inputs.open.some((why) => why.includes(UNRESOLVED))) {
      because.push(...deleted.filter((path) => !because.includes(path)));
    }
    return because.length ? [{ file, because }] : [];
  });
  return { everything, files, deleted };
}
