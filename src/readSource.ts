import type { IImportStatement, IReadSource } from "./types";

const IMPORT = /^import\s+(type\s+)?(?:([\w$*\s{},]+?)\s+from\s+)?(['"])([^'"\n]+)\3/gm;

function splitList(text: string): string[] {
  return text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** The names an import clause binds, by the name the file knows them by, with the name they have in the module. */
function boundNames(clause: string): Map<string, string> {
  const names = new Map<string, string>();
  const braces = /\{([^}]*)\}/.exec(clause);
  for (const part of splitList(clause.replace(/\{[^}]*\}/, ""))) {
    const all = /^\*\s+as\s+(\S+)$/.exec(part);
    names.set(all?.[1] ?? part, all ? "*" : "default");
  }
  for (const part of splitList(braces?.[1] ?? "")) {
    if (part.startsWith("type ")) {
      continue;
    }
    const [imported = "", local = imported] = part.split(/\s+as\s+/);
    names.set(local, imported);
  }
  return names;
}

/**
 * Reads a source for judging. A line is comment when it starts one (`//`, `/*`) or lies inside a block comment that
 * started a line; a comment that starts after code on its line is taken as code. An import statement is read when it
 * starts a line and holds no comment; any other is taken as an ordinary statement.
 */
export function readSource(content: string): IReadSource {
  const text = content.split("\n");
  const comment: boolean[] = [];
  let isInside = false;
  for (const line of text) {
    const trimmed = line.trim();
    const starts = trimmed.startsWith("/*");
    comment.push(isInside || starts || trimmed.startsWith("//"));
    if (isInside || starts) {
      isInside = !trimmed.includes("*/");
    }
  }
  const lineAt = (offset: number): number => content.slice(0, offset).split("\n").length;
  const imports: IImportStatement[] = Array.from(content.matchAll(IMPORT), (match) => {
    const clause = match[2] ?? "";
    const names = boundNames(clause);
    // A statement that names only types loads nothing; one that names nothing at all loads the module for its effects.
    const isTypeOnly = Boolean(match[1]) || (clause !== "" && names.size === 0);
    return {
      first: lineAt(match.index),
      last: lineAt(match.index + match[0].length),
      isTypeOnly,
      source: match[4] ?? "",
      names,
    };
  });
  return { text, comment, imports };
}
