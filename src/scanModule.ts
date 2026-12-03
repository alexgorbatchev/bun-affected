import type { IReachPattern } from "./types";

export type ModuleLoader = "ts" | "tsx" | "js" | "jsx";

export interface IModuleScan {
  imports: string[];
  /** Files read by a fixed path next to the module, relative to the module. */
  files: string[];
  /** The strings in the code that read as paths to files. */
  paths: string[];
  env: string[];
  /** What the module can reach outside the module graph. */
  reaches: string[];
}

/** Built-in modules through which code reaches outside the module graph. */
const REACHING_MODULES =
  /^(?:node:)?(?:fs|fs\/promises|child_process|worker_threads|module|http|https|http2|net|tls|dgram|dns|os|vm|cluster|readline|repl|inspector|sqlite)$|^bun(?::(?!test$).*)?$/;

const REACHES: readonly IReachPattern[] = [
  {
    // Any use of `Bun` but the members listed, which read nothing outside the process.
    pattern:
      /(?<![.\w$])Bun\b(?!\s*\.\s*(?:write|deepEquals|deepMatch|hash|sleep|sleepSync|nanoseconds|inspect|stringWidth|escapeHTML|randomUUIDv7|gc|peek|CryptoHasher|stripANSI|concatArrayBuffers)\b)/,
    what: "Bun, beyond its pure helpers",
  },
  {
    pattern:
      /(?<![.\w$])process\b(?!\s*\.\s*(?:env\s*\.\s*[A-Za-z_$][\w$]*(?!\s*=[^=])|hrtime|memoryUsage|nextTick|exitCode|stdout|stderr|on|off|once|pid|uptime|cpuUsage)\b)/,
    what: "the process, beyond a named environment variable",
  },
  { pattern: /\bimport\s*\.\s*meta\b/, what: "import.meta" },
  { pattern: /\b(?:__dirname|__filename)\b/, what: "its own path" },
  { pattern: /\brequire\s*(?:\(|\.)/, what: "require" },
  { pattern: /\bimport\s*\(\s*(?!['"`][^'"`$]*['"`]\s*[,)])/, what: "a module loaded by a computed name" },
  { pattern: /\bfetch\s*\(/, what: "fetch" },
  {
    pattern: /\bnew\s+(?:Worker|SharedWorker|WebSocket|EventSource|XMLHttpRequest|Function)\b/,
    what: "a worker, a connection or built code",
  },
  { pattern: /\beval\s*\(/, what: "eval" },
  { pattern: /\bmock\s*\.\s*module\b/, what: "a replaced module" },
  { pattern: /\bglobalThis\s*\[/, what: "a global by a computed name" },
  {
    pattern: /\b(?:globalThis|global|window|self)\s*\.\s*(?:Bun|process|require)\b/,
    what: "Bun or the process through the global object",
  },
];

const ENVIRONMENT = /\bprocess\s*\.\s*env\s*\.\s*([A-Za-z_$][\w$]*)/g;

/**
 * A read of a file named by a fixed path next to the module, `Bun.file(new URL('<path>', import.meta.url))`: the file
 * is known before the test runs, so it is an input like a module, not a reach outside the graph.
 */
const FIXED_READ =
  /\bBun\s*\.\s*file\s*\(\s*new\s+URL\s*\(\s*(['"`])([^'"`$\\:/?#%][^'"`$\\:?#%]*)\1\s*,\s*import\s*\.\s*meta\s*\.\s*url\s*\)\s*\)/g;

/** A string that reads as a path to a file, with any query (`'../view.ts?' + name`) left off. */
const PATH_LIKE =
  /(['"`])((?:\.{1,2}\/)+[\w@.-]+(?:\/[\w@.-]+)*|[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z]{1,5})(?:\?[^'"`\n]*)?\1/g;

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)];
}

/**
 * What one module's source says it loads, reads and can reach. What it can reach is read from the source as Bun
 * compiles it, without comments and types, so prose about a process or a file opens nothing. The variables are read
 * from the source as written, because the compiler replaces some (`process.env.NODE_ENV`) by their value.
 */
export function scanModule(text: string, loader: ModuleLoader): IModuleScan {
  const transpiler = new Bun.Transpiler({ loader, deadCodeElimination: false, trimUnusedImports: false });
  const imports = transpiler.scanImports(text).map((found) => found.path);
  const compiled = transpiler.transformSync(text);
  const files = unique(Array.from(compiled.matchAll(FIXED_READ), (match) => match[2] ?? "")).sort();
  const code = compiled.replace(FIXED_READ, '""');
  return {
    imports: unique(imports),
    files,
    paths: unique(Array.from(compiled.matchAll(PATH_LIKE), (match) => match[2] ?? "")).sort(),
    env: unique(Array.from(text.matchAll(ENVIRONMENT), (match) => match[1] ?? "")).sort(),
    reaches: [
      ...imports.filter((path) => REACHING_MODULES.test(path)).map((path) => `the built-in module ${path}`),
      ...REACHES.filter(({ pattern }) => pattern.test(code)).map(({ what }) => what),
    ],
  };
}
