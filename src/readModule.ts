import {
  SyntaxKind,
  isBinaryExpression,
  isCallExpression,
  isElementAccessExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isMetaProperty,
  isNamedImports,
  isNewExpression,
  isPropertyAccessExpression,
  type CallExpression,
  type Identifier,
  type Node,
  type SourceFile,
} from "typescript/ast";
import { isJsDoc, isReference, isTypeDeclaration, isTypeNode, stringValue } from "./syntaxUtils";
import type { IModuleFacts } from "./types";

/** Built-in modules through which code reaches outside the module graph. */
const REACHING_MODULES =
  /^(?:node:)?(?:fs|fs\/promises|child_process|worker_threads|module|http|https|http2|net|tls|dgram|dns|os|vm|cluster|readline|repl|inspector|sqlite)$|^bun(?::(?!test$).*)?$/;

/** Built-in modules that start processes or threads, which coverage does not see. */
const PROCESS_MODULES = /^(?:node:)?(?:child_process|worker_threads)$|^node:(?:vm|cluster)$/;

/** Members of `Bun` that read nothing outside the process. */
const PURE_BUN = new Set([
  "write",
  "deepEquals",
  "deepMatch",
  "hash",
  "sleep",
  "sleepSync",
  "nanoseconds",
  "inspect",
  "stringWidth",
  "escapeHTML",
  "randomUUIDv7",
  "gc",
  "peek",
  "CryptoHasher",
  "stripANSI",
  "concatArrayBuffers",
]);

/** Members of `process` that read nothing outside the process; `env` only with a variable named after it. */
const PURE_PROCESS = new Set([
  "hrtime",
  "memoryUsage",
  "nextTick",
  "exitCode",
  "stdout",
  "stderr",
  "on",
  "off",
  "once",
  "pid",
  "uptime",
  "cpuUsage",
]);

const STARTS_PROCESS = new Set(["spawn", "spawnSync", "$"]);
const CONSTRUCTED_REACHES = new Set([
  "Worker",
  "SharedWorker",
  "WebSocket",
  "EventSource",
  "XMLHttpRequest",
  "Function",
]);
/** The names an identifier must have to matter to a module's reach. */
const WATCHED_NAMES = new Set([
  "Bun",
  "process",
  "__dirname",
  "__filename",
  "require",
  "fetch",
  "eval",
  "mock",
  "globalThis",
  "global",
  "window",
  "self",
]);
const GLOBAL_OBJECTS = new Set(["globalThis", "global", "window", "self"]);
const GLOBAL_REACHES = new Set(["Bun", "process", "require"]);
const LISTS_FOLDER = new Set(["readdirSync", "readdir", "Glob"]);
const OWN_PLACE = new Set(["dir", "dirname", "url", "path", "filename"]);

/** A path in a fixed read: relative, without a query, a scheme or a substitution. */
const FIXED_PATH = /^[^'"`$\\:/?#%][^'"`$\\:?#%]*$/;

/** A string that reads as a path to a file, with any query (`'../view.ts?' + name`) left off. */
const PATH_LIKE = /^((?:\.{1,2}\/)+[\w@.-]+(?:\/[\w@.-]+)*|[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z]{1,5})(?:\?[^\n]*)?$/;

/** What each reach is called; they are reported in this order. */
const REACHES = {
  bun: "Bun, beyond its pure helpers",
  process: "the process, beyond a named environment variable",
  meta: "import.meta",
  ownPath: "its own path",
  require: "require",
  computedImport: "a module loaded by a computed name",
  fetch: "fetch",
  constructed: "a worker, a connection or built code",
  eval: "eval",
  mock: "a replaced module",
  computedGlobal: "a global by a computed name",
  global: "Bun or the process through the global object",
};

function isNamed(node: Node | undefined, name: string): boolean {
  return node !== undefined && isIdentifier(node) && node.text === name;
}

function isImportMeta(node: Node): boolean {
  return isMetaProperty(node) && node.keywordToken === SyntaxKind.ImportKeyword && node.name.text === "meta";
}

/** The name a call or construction calls: `name(…)` or `object.name(…)`. */
function calleeName(node: Node): string | undefined {
  if (!isCallExpression(node) && !isNewExpression(node)) {
    return undefined;
  }
  const callee = node.expression;
  if (isIdentifier(callee)) {
    return callee.text;
  }
  return isPropertyAccessExpression(callee) && isIdentifier(callee.name) ? callee.name.text : undefined;
}

/** `Bun.file(new URL('<path>', import.meta.url))`: the path, when the call reads a fixed file next to the module. */
function fixedRead(node: CallExpression): string | undefined {
  const callee = node.expression;
  if (!isPropertyAccessExpression(callee) || !isNamed(callee.expression, "Bun") || callee.name.text !== "file") {
    return undefined;
  }
  const [url] = node.arguments;
  if (node.arguments.length !== 1 || !url || !isNewExpression(url) || !isNamed(url.expression, "URL")) {
    return undefined;
  }
  const [path, base] = url.arguments ?? [];
  const value = stringValue(path);
  const isModuleUrl =
    base !== undefined &&
    url.arguments?.length === 2 &&
    isPropertyAccessExpression(base) &&
    isImportMeta(base.expression) &&
    base.name.text === "url";
  return value !== undefined && isModuleUrl && FIXED_PATH.test(value) ? value : undefined;
}

function isAssigned(node: Node): boolean {
  const parent = node.parent;
  return (
    isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind >= SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= SyntaxKind.LastAssignment
  );
}

/**
 * What one module says it loads, reads and can reach, read from its syntax tree. Types and comments are not code, so
 * prose or a type about a process or a file opens nothing.
 */
export function readModule(file: SourceFile): IModuleFacts {
  const imports: string[] = [];
  const files: string[] = [];
  const paths = new Set<string>();
  const env = new Set<string>();
  const reaches = new Set<string>();
  let startsProcess = false;
  let startsWorker = false;
  let lists = false;
  let readsOwnPlace = false;

  const loads = (specifier: string | undefined): void => {
    if (specifier !== undefined) {
      imports.push(specifier);
    }
  };

  const readIdentifier = (node: Identifier, isInFixedRead: boolean): void => {
    if (!WATCHED_NAMES.has(node.text) || !isReference(node)) {
      return;
    }
    const parent = node.parent;
    const member = isPropertyAccessExpression(parent) && parent.expression === node ? parent.name.text : undefined;
    switch (node.text) {
      case "Bun":
        startsProcess ||= member !== undefined && STARTS_PROCESS.has(member);
        if (!isInFixedRead && (member === undefined || !PURE_BUN.has(member))) {
          reaches.add(REACHES.bun);
        }
        return;
      case "process": {
        if (member === "env" && isPropertyAccessExpression(parent.parent) && parent.parent.expression === parent) {
          env.add(parent.parent.name.text);
          if (isAssigned(parent.parent)) {
            reaches.add(REACHES.process);
          }
          return;
        }
        readsOwnPlace ||= member === "cwd";
        if (member === undefined || !PURE_PROCESS.has(member)) {
          reaches.add(REACHES.process);
        }
        return;
      }
      case "__dirname":
      case "__filename":
        readsOwnPlace ||= node.text === "__dirname";
        reaches.add(REACHES.ownPath);
        return;
      case "require":
        if ((isCallExpression(parent) && parent.expression === node) || member !== undefined) {
          reaches.add(REACHES.require);
        }
        return;
      case "fetch":
        reaches.add(REACHES.fetch);
        return;
      case "eval":
        reaches.add(REACHES.eval);
        return;
      case "mock":
        if (member === "module") {
          reaches.add(REACHES.mock);
        }
        return;
      default:
        if (GLOBAL_OBJECTS.has(node.text)) {
          if (isElementAccessExpression(parent) && parent.expression === node && node.text === "globalThis") {
            reaches.add(REACHES.computedGlobal);
          }
          if (member !== undefined && GLOBAL_REACHES.has(member)) {
            reaches.add(REACHES.global);
          }
        }
    }
  };

  const readCall = (node: CallExpression, isInFixedRead: boolean): boolean => {
    const [first] = node.arguments;
    if (node.expression.kind === SyntaxKind.ImportKeyword) {
      const specifier = stringValue(first);
      loads(specifier);
      if (specifier === undefined && !isInFixedRead) {
        reaches.add(REACHES.computedImport);
      }
    } else if (isNamed(node.expression, "require")) {
      loads(stringValue(first));
    }
    lists ||= LISTS_FOLDER.has(calleeName(node) ?? "");
    const fixed = fixedRead(node);
    if (fixed === undefined) {
      return isInFixedRead;
    }
    files.push(fixed);
    return true;
  };

  const visit = (node: Node, isInFixedRead: boolean): void => {
    let isFixed = isInFixedRead;
    switch (node.kind) {
      case SyntaxKind.InterfaceDeclaration:
      case SyntaxKind.TypeAliasDeclaration:
        return;
      case SyntaxKind.ImportDeclaration:
      case SyntaxKind.ExportDeclaration:
      case SyntaxKind.ImportEqualsDeclaration:
        if (isTypeDeclaration(node)) {
          return;
        }
        readModuleStatement(node);
        break;
      case SyntaxKind.VariableStatement:
      case SyntaxKind.FunctionDeclaration:
      case SyntaxKind.ClassDeclaration:
      case SyntaxKind.EnumDeclaration:
      case SyntaxKind.ModuleDeclaration:
        if (isTypeDeclaration(node)) {
          return;
        }
        break;
      case SyntaxKind.CallExpression:
        if (isCallExpression(node)) {
          isFixed = readCall(node, isInFixedRead);
        }
        break;
      case SyntaxKind.NewExpression:
        if (isNewExpression(node) && isIdentifier(node.expression) && CONSTRUCTED_REACHES.has(node.expression.text)) {
          startsWorker ||= node.expression.text === "Worker";
          reaches.add(REACHES.constructed);
        }
        lists ||= LISTS_FOLDER.has(calleeName(node) ?? "");
        break;
      case SyntaxKind.MetaProperty:
        if (isImportMeta(node)) {
          const parent = node.parent;
          readsOwnPlace ||= isPropertyAccessExpression(parent) && OWN_PLACE.has(parent.name.text);
          if (!isInFixedRead) {
            reaches.add(REACHES.meta);
          }
        }
        return;
      case SyntaxKind.Identifier:
        if (isIdentifier(node)) {
          readIdentifier(node, isInFixedRead);
        }
        return;
      case SyntaxKind.StringLiteral:
      case SyntaxKind.NoSubstitutionTemplateLiteral: {
        const found = PATH_LIKE.exec(stringValue(node) ?? "")?.[1];
        if (found !== undefined) {
          paths.add(found);
        }
        return;
      }
      default:
        if (isJsDoc(node) || isTypeNode(node)) {
          return;
        }
    }
    node.forEachChild((child) => visit(child, isFixed));
  };

  const readModuleStatement = (node: Node): void => {
    if (isImportEqualsDeclaration(node)) {
      if (isExternalModuleReference(node.moduleReference)) {
        loads(stringValue(node.moduleReference.expression));
      }
      return;
    }
    if (!isImportDeclaration(node) && !isExportDeclaration(node)) {
      return;
    }
    const specifier = stringValue(node.moduleSpecifier);
    loads(specifier);
    const bindings = isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
    if (specifier === "bun" && bindings && isNamedImports(bindings)) {
      startsProcess ||= bindings.elements.some(
        (element) => !element.isTypeOnly && STARTS_PROCESS.has((element.propertyName ?? element.name).text),
      );
    }
  };

  visit(file, false);

  const unique = [...new Set(imports)];
  startsProcess ||= unique.some((specifier) => PROCESS_MODULES.test(specifier));
  return {
    imports: unique,
    files: [...new Set(files)].sort(),
    paths: [...paths].sort(),
    env: [...env].sort(),
    reaches: [
      ...unique.filter((path) => REACHING_MODULES.test(path)).map((path) => `the built-in module ${path}`),
      ...Object.values(REACHES).filter((what) => reaches.has(what)),
    ],
    startsProcess,
    startsWorker,
    listsFolders: lists && readsOwnPlace,
  };
}
