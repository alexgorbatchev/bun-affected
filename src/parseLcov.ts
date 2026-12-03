import { relative, sep } from "node:path";
import type { ILineHits } from "./types";

interface ILineSets {
  lines: Set<number>;
  hit: Set<number>;
}

function sorted(set: Set<number>): number[] {
  return [...set].sort((a, b) => a - b);
}

/**
 * The executable and the executed lines per source of one LCOV report, with paths relative to `root`. Files in
 * node_modules and files outside `root` are left out.
 */
export function parseLcov(text: string, root: string): Map<string, ILineHits> {
  const files = new Map<string, ILineSets>();
  let current: ILineSets | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("SF:")) {
      // A module loaded again under a query (`view.ts?fresh`) is the same source.
      const source = line.slice(3).trim().replace(/\?.*$/, "");
      const path = (source.startsWith(sep) ? relative(root, source) : source).split(sep).join("/");
      if (path.startsWith("..") || path.split("/").includes("node_modules")) {
        current = undefined;
      } else {
        current = files.get(path) ?? { lines: new Set(), hit: new Set() };
        files.set(path, current);
      }
    } else if (current && line.startsWith("DA:")) {
      const [number, count] = line.slice(3).split(",");
      current.lines.add(Number(number));
      if (Number(count) > 0) {
        current.hit.add(Number(number));
      }
    }
  }
  return new Map([...files].map(([path, { lines, hit }]) => [path, { lines: sorted(lines), hit: sorted(hit) }]));
}
