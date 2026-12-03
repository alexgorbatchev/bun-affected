import { rangesOverlap } from "./lineRanges";
import type { ICoverageMap } from "./types";

interface IDecodedHits {
  mask: Uint8Array;
  lines: number[];
}

/** Questions a selection asks of a map. */
export interface ICoverageMapReader {
  /** Whether the map holds lines of `path`. */
  has: (path: string) => boolean;
  blob: (path: string) => string | undefined;
  /** Whether the map can speak for `test`: it ran, passed, ran the same lines twice and left coverage. */
  isJudged: (test: string) => boolean;
  /** Whether a line of `path` from `first` to `last` can run at all. */
  isExecutable: (path: string, first: number, last: number) => boolean;
  /** Tests that ran a line of `path` from `first` to `last`. */
  ran: (path: string, first: number, last: number) => string[];
  /** Tests that ran any line of `path`, so loaded it. */
  loaded: (path: string) => string[];
  seconds: (test: string) => number | undefined;
}

export function readCoverageMap(map: ICoverageMap): ICoverageMapReader {
  const index = new Map(map.tests.map((test, at) => [test, at]));
  const unjudged = new Set(map.unjudged);
  const decoded = new Map<string, IDecodedHits[]>();

  const hitsOf = (path: string): IDecodedHits[] => {
    const known = decoded.get(path);
    if (known) {
      return known;
    }
    const created = (map.sources[path]?.hits ?? []).map(([key, lines]) => ({
      mask: new Uint8Array(Buffer.from(key, "base64")),
      lines,
    }));
    decoded.set(path, created);
    return created;
  };

  const ran = (path: string, first: number, last: number): string[] => {
    const all = new Uint8Array(Math.ceil(map.tests.length / 8));
    for (const { mask, lines } of hitsOf(path)) {
      if (rangesOverlap(lines, first, last)) {
        for (let at = 0; at < all.length; at++) {
          all[at] = (all[at] ?? 0) | (mask[at] ?? 0);
        }
      }
    }
    return map.tests.filter((_, at) => ((all[at >> 3] ?? 0) & (1 << (at & 7))) !== 0);
  };

  return {
    has: (path) => map.sources[path] !== undefined,
    blob: (path) => map.sources[path]?.blob,
    isJudged: (test) => {
      const at = index.get(test);
      return at !== undefined && !unjudged.has(at);
    },
    isExecutable: (path, first, last) => rangesOverlap(map.sources[path]?.lines ?? [], first, last),
    ran,
    loaded: (path) => ran(path, 1, Number.MAX_SAFE_INTEGER),
    seconds: (test) => {
      const at = index.get(test);
      return at === undefined ? undefined : map.seconds[at];
    },
  };
}
