import type { IReadSource } from "./types";

/**
 * Names `old` exports as values that `now` no longer does. A module that imports such a name fails to load, so the
 * loss reaches every test that loaded the file, whether or not it ran the code behind the name.
 */
export function lostExports(old: IReadSource, now: IReadSource): string[] {
  const is = new Set(now.exports);
  return old.exports.filter((name) => !is.has(name));
}
