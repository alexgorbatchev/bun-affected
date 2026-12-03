import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import { isRecord } from "./isRecord";
import { scanModule, type ModuleLoader } from "./scanModule";
import type { IModuleGraph, ITestInputs } from "./types";

const SCRIPT_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

interface IScannedModule {
  modules: string[];
  named: string[];
  packages: string[];
  env: string[];
  reaches: string[];
}

function loaderOf(path: string): ModuleLoader {
  const extension = extname(path);
  if (extension === ".tsx") {
    return "tsx";
  }
  if (extension === ".jsx") {
    return "jsx";
  }
  return [".js", ".mjs", ".cjs"].includes(extension) ? "js" : "ts";
}

/** The package folder a file under node_modules belongs to. */
function packageFolder(path: string): string {
  const parts = path.split(sep);
  const at = parts.lastIndexOf("node_modules");
  const scoped = parts[at + 1]?.startsWith("@") ?? false;
  return parts.slice(0, at + (scoped ? 3 : 2)).join(sep);
}

function readPackageIdentity(folder: string, root: string): string {
  const manifest: unknown = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const name = isRecord(manifest) && typeof manifest["name"] === "string" ? manifest["name"] : relative(root, folder);
  const version = isRecord(manifest) && typeof manifest["version"] === "string" ? manifest["version"] : "unversioned";
  return `${name}@${version}`;
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/**
 * Reads module graphs of the project at `root`, scanning each module once however many tests load it.
 *
 * The graph is exact only for a test whose modules cannot reach anything but each other. A module that can read a
 * file, start a process, load a module by a computed name or read an environment variable by a computed name makes
 * the test open: its result can depend on anything in the project. Only an open module can load or read a file by a
 * name it holds in a string, so only there do the strings that read as paths count. Such a string names a file next to
 * the module when it starts with a dot, and otherwise a file under one of `sourceRoots`.
 */
export function createModuleGraph(root: string, sourceRoots: readonly string[] = ["."]): IModuleGraph {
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

  const scannedModules = new Map<string, IScannedModule>();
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

  const scan = (path: string): IScannedModule => {
    const seen = scannedModules.get(path);
    if (seen) {
      return seen;
    }
    const result: IScannedModule = { modules: [], named: [], packages: [], env: [], reaches: [] };
    scannedModules.set(path, result);
    // A module that is not a script (JSON, text, styles) is an input by its content and loads nothing.
    if (!SCRIPT_EXTENSIONS.has(extname(path))) {
      return result;
    }
    const found = scanModule(readFileSync(path, "utf8"), loaderOf(path));
    result.env = found.env;
    result.reaches = found.reaches;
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

  const inputs = (test: string): ITestInputs => {
    const modules = new Set<string>();
    const packages = new Set<string>();
    const env = new Set<string>();
    const open: string[] = [];
    const queue = [join(root, test)];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (modules.has(next)) {
        continue;
      }
      modules.add(next);
      const scanned = scan(next);
      scanned.packages.forEach((name) => packages.add(name));
      scanned.env.forEach((name) => env.add(name));
      scanned.reaches.forEach((what) => open.push(`${relative(root, next)}: ${what}`));
      queue.push(...scanned.modules);
    }
    // What open modules name, and everything that loads or names in turn, besides the modules themselves.
    const named = new Set<string>();
    const names = [...modules].flatMap((path) => scan(path).named);
    for (let next = names.pop(); next !== undefined; next = names.pop()) {
      if (modules.has(next) || named.has(next)) {
        continue;
      }
      named.add(next);
      const scanned = scan(next);
      names.push(...scanned.modules, ...scanned.named);
    }
    return {
      modules: [...modules].map((path) => relative(root, path)).sort(),
      named: [...named].map((path) => relative(root, path)).sort(),
      packages: [...packages].sort(),
      env: [...env].sort(),
      open: open.sort(),
    };
  };

  const loads = (path: string): string[] => {
    const scanned = scan(join(root, path));
    return [...new Set([...scanned.modules, ...scanned.named])].map((file) => relative(root, file));
  };

  return { inputs, loads };
}
