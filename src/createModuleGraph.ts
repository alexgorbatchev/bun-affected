import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import type { ISourceReader } from "./createSourceReader";
import { isRecord } from "./isRecord";
import type { IModuleFacts, IModuleGraph, ITestInputs, PathPredicate } from "./types";

const SCRIPT_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

interface IScannedModule {
  modules: string[];
  named: string[];
  packages: string[];
  env: string[];
  reaches: string[];
}

/** The modules to scan next after one that was scanned. */
type NextModules = (scanned: IScannedModule) => string[];

/** The package folder a file under node_modules belongs to. */
function packageFolder(path: string): string {
  const parts = path.split(sep);
  const at = parts.lastIndexOf("node_modules");
  const scoped = parts[at + 1]?.startsWith("@") ?? false;
  return parts.slice(0, at + (scoped ? 3 : 2)).join(sep);
}

/**
 * What tells one installed copy of a package from another. Two commits of a package installed from GitHub can carry the
 * same version, so the commit Bun records beside the package is part of its identity.
 */
function readPackageIdentity(folder: string, root: string): string {
  const manifest: unknown = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const name = isRecord(manifest) && typeof manifest["name"] === "string" ? manifest["name"] : relative(root, folder);
  const version = isRecord(manifest) && typeof manifest["version"] === "string" ? manifest["version"] : "unversioned";
  const tag = join(folder, ".bun-tag");
  const commit = existsSync(tag) ? `#${readFileSync(tag, "utf8").trim()}` : "";
  return `${name}@${version}${commit}`;
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/**
 * Reads module graphs of the project at `root`, scanning each module once however many tests load it. Modules are
 * parsed by `reader`, which hands the same parse to the judging of changed lines.
 *
 * The graph is exact only for a test whose modules cannot reach anything but each other. A module that can read a
 * file, start a process, load a module by a computed name or read an environment variable by a computed name makes
 * the test open: its result can depend on anything in the project. Only an open module can load or read a file by a
 * name it holds in a string, so only there do the strings that read as paths count. Such a string names a file next to
 * the module when it starts with a dot, and otherwise a file under one of `sourceRoots`.
 */
export function createModuleGraph(
  root: string,
  reader: ISourceReader,
  sourceRoots: readonly string[] = ["."],
): IModuleGraph {
  const isInside = (path: string): boolean =>
    !relative(root, path).startsWith("..") && !path.split(sep).includes("node_modules");

  const namedFile = (from: string, path: string): string | undefined => {
    if (path.startsWith(".")) {
      try {
        const resolved = Bun.resolveSync(path, dirname(from));
        return resolved.startsWith(sep) && isInside(resolved) && isFile(resolved) ? resolved : undefined;
      } catch {
        return undefined;
      }
    }
    return sourceRoots.map((sourceRoot) => join(root, sourceRoot, path)).find((full) => isInside(full) && isFile(full));
  };

  const scannedModules = new Map<string, Promise<IScannedModule>>();
  const testInputs = new Map<string, Promise<ITestInputs>>();
  const versions = new Map<string, string>();

  const packageOf = (path: string): string => {
    const folder = packageFolder(path);
    const known = versions.get(folder);
    if (known !== undefined) {
      return known;
    }
    const identity = readPackageIdentity(folder, root);
    versions.set(folder, identity);
    return identity;
  };

  /** What the script at `path` (absolute) says it does; nothing for a file that is not a script or not there. */
  const readFacts = async (path: string): Promise<IModuleFacts | undefined> => {
    // A module that is not a script (JSON, text, styles) is an input by its content and loads nothing.
    if (!SCRIPT_EXTENSIONS.has(extname(path)) || !isFile(path)) {
      return undefined;
    }
    return reader.module(path, readFileSync(path, "utf8"));
  };
  const factsOf = new Map<string, Promise<IModuleFacts | undefined>>();
  const facts = (path: string): Promise<IModuleFacts | undefined> => {
    const known = factsOf.get(path);
    if (known) {
      return known;
    }
    const created = readFacts(path);
    factsOf.set(path, created);
    return created;
  };

  const scanNew = async (path: string): Promise<IScannedModule> => {
    const result: IScannedModule = { modules: [], named: [], packages: [], env: [], reaches: [] };
    const found = await facts(path);
    if (!found) {
      return result;
    }
    result.env = found.env;
    result.reaches = [...found.reaches];
    for (const file of found.files) {
      const read = join(dirname(path), file);
      if (!existsSync(read) || relative(root, read).startsWith("..")) {
        result.reaches.push(`a file outside the checkout or missing (${file})`);
      } else {
        result.modules.push(read);
      }
    }
    for (const specifier of found.imports) {
      if (/^(?:node:|bun:)/.test(specifier) || specifier === "bun") {
        continue;
      }
      let resolved: string;
      try {
        // A query (`'./view.ts?fresh'`) loads a fresh copy of the same module.
        resolved = Bun.resolveSync(specifier.replace(/\?.*$/s, ""), dirname(path));
      } catch {
        result.reaches.push(`a module that cannot be found (${specifier})`);
        continue;
      }
      // A built-in named without its prefix resolves to its own name.
      if (!resolved.startsWith(sep)) {
        continue;
      }
      if (resolved.split(sep).includes("node_modules")) {
        result.packages.push(packageOf(resolved));
      } else if (!existsSync(resolved) || relative(root, resolved).startsWith("..")) {
        result.reaches.push(`a module outside the checkout (${specifier})`);
      } else {
        result.modules.push(resolved);
      }
    }
    if (result.reaches.length) {
      const named = found.paths.map((candidate) => namedFile(path, candidate));
      result.named = [...new Set(named.filter((file): file is string => file !== undefined && file !== path))];
    }
    return result;
  };

  const scan = (path: string): Promise<IScannedModule> => {
    const seen = scannedModules.get(path);
    if (seen) {
      return seen;
    }
    const created = scanNew(path);
    scannedModules.set(path, created);
    return created;
  };

  /** Scans `start` and everything `next` gives for each module, a level at a time, every module of a level at once. */
  const reach = async (
    start: readonly string[],
    isKnown: PathPredicate,
    next: NextModules,
  ): Promise<Map<string, IScannedModule>> => {
    const found = new Map<string, IScannedModule>();
    let level = [...new Set(start)];
    while (level.length > 0) {
      const fresh = level.filter((path) => !found.has(path) && !isKnown(path));
      const scanned = await Promise.all(fresh.map(scan));
      fresh.forEach((path, at) => {
        const one = scanned[at];
        if (one) {
          found.set(path, one);
        }
      });
      level = [...new Set(scanned.flatMap(next))];
    }
    return found;
  };

  const inputsNew = async (test: string): Promise<ITestInputs> => {
    const loaded = await reach(
      [join(root, test)],
      () => false,
      (scanned) => scanned.modules,
    );
    const modules = new Set(loaded.keys());
    const packages = new Set<string>();
    const env = new Set<string>();
    const open: string[] = [];
    for (const [path, scanned] of loaded) {
      scanned.packages.forEach((name) => packages.add(name));
      scanned.env.forEach((name) => env.add(name));
      scanned.reaches.forEach((what) => open.push(`${relative(root, path)}: ${what}`));
    }
    // What open modules name, and everything that loads or names in turn, besides the modules themselves.
    const named = new Set(
      (
        await reach(
          [...loaded.values()].flatMap((scanned) => scanned.named),
          (path) => modules.has(path),
          (scanned) => [...scanned.modules, ...scanned.named],
        )
      ).keys(),
    );
    return {
      modules: [...modules].map((path) => relative(root, path)).sort(),
      named: [...named].map((path) => relative(root, path)).sort(),
      packages: [...packages].sort(),
      env: [...env].sort(),
      open: open.sort(),
    };
  };

  const inputs = (test: string): Promise<ITestInputs> => {
    const known = testInputs.get(test);
    if (known) {
      return known;
    }
    const created = inputsNew(test);
    testInputs.set(test, created);
    return created;
  };

  const loads = async (path: string): Promise<string[]> => {
    const scanned = await scan(join(root, path));
    return [...new Set([...scanned.modules, ...scanned.named])].map((file) => relative(root, file));
  };

  return { inputs, loads, module: (path) => facts(join(root, path)) };
}
