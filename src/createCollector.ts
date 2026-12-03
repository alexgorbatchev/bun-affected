import { gitBlob } from "./gitBlob";
import { toRanges } from "./lineRanges";
import { MAP_VERSION } from "./constants";
import type { ICoverageMap, ILineHits } from "./types";

export interface IRunRecord {
  hits?: Map<string, ILineHits>;
  isPassed: boolean;
  seconds: number;
}

export interface IMapDetails {
  revision: string;
  builtAt: string;
  runtime: string;
  notes?: Record<string, string>;
}

interface ISourceBits {
  lines: Set<number>;
  hit: Map<number, Uint8Array>;
}

export interface ICollector {
  add: (index: number, record: IRunRecord) => void;
  /** The map. `content` reads a source as the tests ran it; a source that is gone is left out. */
  finish: (details: IMapDetails, content: (path: string) => string | undefined) => ICoverageMap;
}

function byNumber(a: number, b: number): number {
  return a - b;
}

/**
 * Gathers the coverage of each test file's own run into a map. A test that failed or left no coverage is listed as
 * unjudged and adds no lines: what it ran before it failed is not what it runs when it passes.
 */
export function createCollector(tests: string[]): ICollector {
  const size = Math.ceil(tests.length / 8);
  const sources = new Map<string, ISourceBits>();
  const seconds = tests.map(() => 0);
  const unjudged = new Set(tests.map((_, index) => index));

  const bitsOf = (path: string): ISourceBits => {
    const known = sources.get(path);
    if (known) {
      return known;
    }
    const created: ISourceBits = { lines: new Set<number>(), hit: new Map<number, Uint8Array>() };
    sources.set(path, created);
    return created;
  };

  const markHit = (source: ISourceBits, line: number, index: number): void => {
    const mask = source.hit.get(line) ?? new Uint8Array(size);
    source.hit.set(line, mask);
    mask[index >> 3] = (mask[index >> 3] ?? 0) | (1 << (index & 7));
  };

  return {
    add(index, record) {
      seconds[index] = record.seconds;
      if (!record.isPassed || !record.hits?.size) {
        return;
      }
      unjudged.delete(index);
      for (const [path, { lines, hit }] of record.hits) {
        const source = bitsOf(path);
        lines.forEach((line) => source.lines.add(line));
        hit.forEach((line) => markHit(source, line, index));
      }
    },
    finish(details, content) {
      const out: ICoverageMap["sources"] = {};
      for (const path of [...sources.keys()].sort()) {
        const text = content(path);
        const source = sources.get(path);
        if (text === undefined || source === undefined) {
          continue;
        }
        const bySet = new Map<string, number[]>();
        for (const line of [...source.hit.keys()].sort(byNumber)) {
          const key = Buffer.from(source.hit.get(line) ?? new Uint8Array(size)).toString("base64");
          bySet.set(key, [...(bySet.get(key) ?? []), line]);
        }
        out[path] = {
          blob: gitBlob(text),
          lines: toRanges([...source.lines].sort(byNumber)),
          hits: [...bySet].map(([key, lines]) => [key, toRanges(lines)]),
        };
      }
      return {
        version: MAP_VERSION,
        ...details,
        tests,
        seconds,
        unjudged: [...unjudged].sort(byNumber),
        sources: out,
      };
    },
  };
}
