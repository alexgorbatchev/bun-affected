import type { IReadSource } from "./types";

export interface IImportChange {
  /** Names that now come from another module or under another name, or are no longer imported. */
  names: string[];
  /** The old lines that use those names. */
  uses: number[];
  /** Modules the file loads now and did not before. */
  came: string[];
  /** Modules imported only for their effects that came or went. */
  effects: string[];
}

function escapeName(name: string): string {
  return name.replace(/\$/g, "\\$");
}

/** Whether `name` stands as a word in `line`. */
export function mentionsName(line: string, name: string): boolean {
  return new RegExp(`(?<![\\w$])${escapeName(name)}(?![\\w$])`).test(line);
}

function isInImport(source: IReadSource, number: number): boolean {
  return source.imports.some((one) => number >= one.first && number <= one.last);
}

function bindings(source: IReadSource): Map<string, string> {
  return new Map(
    source.imports
      .filter((one) => !one.isTypeOnly)
      .flatMap((one) => [...one.names].map(([local, imported]) => [local, `${one.source}#${imported}`] as const)),
  );
}

function sourcesOf(source: IReadSource, isEffect: boolean): Set<string> {
  return new Set(
    source.imports.filter((one) => !one.isTypeOnly && (one.names.size === 0) === isEffect).map((one) => one.source),
  );
}

/**
 * What a change of import statements does to the old file. A name that now comes from another module or under another
 * exported name, or is no longer imported (the file may define it itself now), changes every old line that uses it
 * (`uses`, line numbers). A module the file loads now and did not before (`came`) runs its own statements in every test
 * that loads the file and did not load that module. A module imported only for its effects that came or went
 * (`effects`) changes what loading the file does. A name added from a module the file already loaded changes nothing
 * by itself: its uses are differences of their own.
 */
export function diffImports(old: IReadSource, now: IReadSource): IImportChange {
  const was = bindings(old);
  const is = bindings(now);
  const names = [...was]
    .filter(([local, from]) => is.get(local) !== from)
    .map(([local]) => local)
    .sort();
  const uses = old.text.flatMap((line, at) =>
    !isInImport(old, at + 1) && names.some((name) => mentionsName(line, name)) ? [at + 1] : [],
  );
  const wasEffects = sourcesOf(old, true);
  const isEffects = sourcesOf(now, true);
  const wasLoaded = new Set([...sourcesOf(old, false), ...wasEffects]);
  return {
    names,
    uses,
    came: [...sourcesOf(now, false)].filter((source) => !wasLoaded.has(source)).sort(),
    effects: [...new Set([...wasEffects, ...isEffects])]
      .filter((source) => wasEffects.has(source) !== isEffects.has(source))
      .sort(),
  };
}
