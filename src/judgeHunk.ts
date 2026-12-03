import { keptFunction } from "./keptFunction";
import type { IHunk, IReadSource, Judgement, LinePredicate, LinesPredicate } from "./types";

const CLOSER = /^[}\])]/;
const TYPE =
  /^(?:export\s+)?(?:declare\s+)?(?:type\s+[\w$]+\s*(?:<.*>)?\s*=|interface\s+[\w$]+|declare\s)|^import\s+type\b|^export\s+type\s*\{/;
const FUNCTION = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\b/;
/**
 * A declaration that does nothing when the module loads: a variable without a value, with a literal, or with a
 * function, and a class. Added on its own it cannot change what ran before; whatever uses it is a difference of its own.
 */
const QUIET =
  /^(?:export\s+)?(?:(?:abstract\s+)?class\s+[\w$]+|(?:const|let|var)\s+[\w$]+(?:\s*:[^=]+)?\s*(?:;|=\s*(?:(?:async\s+)?(?:\([^()]*\)|[\w$]+)\s*(?::[^=]+)?=>|(?:async\s+)?function\b|(?:-?\d[\w.]*|'[^']*'|"[^"]*"|true|false|null|undefined)\s*;)))/;

function indentOfText(line: string): number {
  const leading = line.slice(0, line.length - line.trimStart().length);
  return leading.length + leading.split("\t").length - 1;
}

function lineAt(source: IReadSource, number: number): string {
  return source.text[number - 1] ?? "";
}

/** Whether line `number` of `source` is code: there, not blank and not comment. */
function isCode(source: IReadSource, number: number): boolean {
  return (
    number >= 1 && number <= source.text.length && lineAt(source, number).trim() !== "" && !source.comment[number - 1]
  );
}

function indentOf(source: IReadSource, number: number): number {
  return indentOfText(lineAt(source, number));
}

function isInImport(source: IReadSource, number: number): boolean {
  return source.imports.some((one) => number >= one.first && number <= one.last);
}

interface ITopLine {
  source: IReadSource;
  number: number;
}

/**
 * Judges one difference between `old` (the file at the map's commit, whose line numbers the map holds) and `now`.
 *
 * The block is found by indentation, which a formatter keeps: it runs from the nearest code line above the difference
 * that is indented less than every changed line (its opening line) to the line before the next one below that is
 * indented no more than the opening line. Bun counts a line as run when any code on it ran, so a test that entered a
 * block ran its opening line (the condition, the loop head, the header of the function it called), and an added line
 * needs no line number of its own in the map. A block without any executable line is widened to the block around it.
 * Changed code that is not indented at all is a statement of the module, unless it is a function or a type, a
 * declaration added on its own that does nothing when the module loads, or a function the module keeps in a variable
 * without exporting it, which is judged by the lines that use its name.
 */
export function judgeHunk(old: IReadSource, now: IReadSource, hunk: IHunk, isExecutable: LinesPredicate): Judgement {
  const span = (source: IReadSource, start: number, count: number): number[] =>
    Array.from({ length: count }, (_, at) => start + at).filter((number) => isCode(source, number));
  const removed = span(old, hunk.oldStart, hunk.oldCount);
  const added = span(now, hunk.newStart, hunk.newCount);
  if (removed.length + added.length === 0) {
    return { kind: "inert" };
  }
  if (removed.every((number) => isInImport(old, number)) && added.every((number) => isInImport(now, number))) {
    return { kind: "imports" };
  }

  // The old lines next to the difference; a count of 0 puts it after `oldStart`.
  const before = hunk.oldCount ? hunk.oldStart - 1 : hunk.oldStart;
  const after = hunk.oldCount ? hunk.oldStart + hunk.oldCount : hunk.oldStart + 1;
  const above = (from: number, accept: LinePredicate): number => {
    for (let number = from; number >= 1; number--) {
      if (isCode(old, number) && accept(number)) {
        return number;
      }
    }
    return 0;
  };
  const below = (from: number, accept: LinePredicate): number => {
    for (let number = from; number <= old.text.length; number++) {
      if (isCode(old, number) && accept(number)) {
        return number;
      }
    }
    return old.text.length + 1;
  };
  const least = Math.min(
    ...removed.map((number) => indentOf(old, number)),
    ...added.map((number) => indentOf(now, number)),
  );

  if (least > 0) {
    let first = above(before, (number) => indentOf(old, number) < least);
    for (;;) {
      if (first === 0) {
        return { kind: "loaded", why: "changed code with no block around it" };
      }
      const opening = lineAt(old, first).trim();
      if (TYPE.test(opening)) {
        return { kind: "inert" };
      }
      const level = indentOf(old, first);
      const last = below(after, (number) => indentOf(old, number) <= level) - 1;
      const kept = level === 0 ? keptFunction(opening) : undefined;
      if (kept) {
        return { kind: "uses", name: kept, first, last: last + 1 };
      }
      if (isExecutable(first, last)) {
        return { kind: "lines", first, last };
      }
      if (level === 0) {
        return { kind: "loaded", why: `no executable line in the block that starts at line ${first}` };
      }
      first = above(first - 1, (number) => indentOf(old, number) < level);
    }
  }

  const top: ITopLine[] = [
    ...removed.filter((number) => indentOf(old, number) === 0).map((number) => ({ source: old, number })),
    ...added.filter((number) => indentOf(now, number) === 0).map((number) => ({ source: now, number })),
  ];
  // One function kept in a variable, before and after: its closing line apart, every changed line of the module names it.
  const names = top
    .filter(({ source, number }) => !CLOSER.test(lineAt(source, number)))
    .map(({ source, number }) => keptFunction(lineAt(source, number)));
  const declared = removed.find(
    (number) => indentOf(old, number) === 0 && keptFunction(lineAt(old, number)) !== undefined,
  );
  const [keptName] = names;
  if (declared !== undefined && keptName !== undefined && names.every((name) => name === keptName)) {
    const end = below(declared + 1, (number) => indentOf(old, number) === 0 && !CLOSER.test(lineAt(old, number))) - 1;
    return { kind: "uses", name: keptName, first: declared, last: Math.max(declared, end) };
  }
  for (const { source, number } of top) {
    const line = lineAt(source, number);
    if (removed.length === 0 && !isInImport(source, number) && QUIET.test(line)) {
      continue;
    }
    if (isInImport(source, number) || !(CLOSER.test(line) || TYPE.test(line) || FUNCTION.test(line))) {
      return { kind: "loaded", why: `a statement of the module (${line.trim().slice(0, 60)})` };
    }
  }
  // Only functions, types and closing lines changed at the top: the old functions the difference lies in or took away.
  let start = hunk.oldCount ? hunk.oldStart : Infinity;
  let end = hunk.oldCount ? hunk.oldStart + hunk.oldCount - 1 : 0;
  const previous = above(before, () => true);
  const next = below(after, () => true);
  if (previous && indentOf(old, previous) > 0) {
    start = Math.min(start, previous);
  }
  if (isCode(old, next) && indentOf(old, next) > 0) {
    end = Math.max(end, next);
  }
  if (start > end) {
    return { kind: "inert" };
  }
  const first = above(start, (number) => indentOf(old, number) === 0 && !CLOSER.test(lineAt(old, number))) || 1;
  const last = Math.min(
    old.text.length,
    below(end, (number) => indentOf(old, number) === 0),
  );
  return isExecutable(first, last) ? { kind: "lines", first, last } : { kind: "inert" };
}
