import { isAbsolute, relative, resolve, sep } from "node:path";

interface ICoveragePoint {
  kind: "line" | "branch" | "function";
  line: number;
  name?: string;
  covered: boolean;
  tests: string[];
}

export function coveragePath(root: string, path: string): string | undefined {
  const local = relative(root, resolve(root, path));
  if (!local || local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) {
    return undefined;
  }
  return local.split(sep).join("/");
}

export function readLcovPoints(report: string, root: string): Map<string, ICoveragePoint[]> {
  const files = new Map<string, Map<string, ICoveragePoint>>();
  let points: Map<string, ICoveragePoint> | undefined;
  let test: string | undefined;
  const functions = new Map<string, number | undefined>();
  const functionCounts = new Map<string, number>();

  const add = (kind: ICoveragePoint["kind"], line: number, covered: boolean, name?: string) => {
    if (!points || !Number.isSafeInteger(line) || line <= 0) {
      return;
    }
    const key = JSON.stringify([kind, line, name]);
    const point = points.get(key) ?? { kind, line, name, covered: false, tests: [] };
    if (covered) {
      point.covered = true;
      if (test && !point.tests.includes(test)) {
        point.tests.push(test);
      }
    }
    points.set(key, point);
  };
  const finish = () => {
    for (const [name, count] of functionCounts) {
      const line = functions.get(name);
      if (line !== undefined) {
        add("function", line, count > 0, name);
      }
    }
    functions.clear();
    functionCounts.clear();
    points = undefined;
    test = undefined;
  };
  for (const record of report.split(/\r?\n/u)) {
    if (record === "end_of_record") {
      finish();
    } else if (record.startsWith("TN:")) {
      finish();
      test = record.slice(3).trim();
    } else if (record.startsWith("SF:")) {
      if (points) {
        finish();
      }
      const path = coveragePath(root, record.slice(3).trim());
      if (path) {
        points = files.get(path) ?? new Map();
        files.set(path, points);
      }
    } else if (points) {
      const [first, second, third, fourth] = record.slice(record.indexOf(":") + 1).split(",");
      if (record.startsWith("DA:")) {
        add("line", Number(first), Number(second) > 0);
      } else if (record.startsWith("BRDA:")) {
        add("branch", Number(first), Number(fourth) > 0, `${second}.${third}`);
      } else if (record.startsWith("FN:")) {
        const match = /^FN:(\d+),(?:\d+,)?(.+)$/u.exec(record);
        const name = match?.[2];
        if (name) {
          const line = Number(match?.[1]);
          functions.set(name, !functions.has(name) || functions.get(name) === line ? line : undefined);
        }
      } else if (record.startsWith("FNDA:") && first) {
        functionCounts.set(record.slice("FNDA:".length + first.length + 1), Number(first));
      } else if (record.startsWith("FNL:") && first) {
        functions.set(`index:${first}`, Number(second));
      } else if (record.startsWith("FNA:") && first) {
        const line = functions.get(`index:${first}`);
        if (line !== undefined) {
          add(
            "function",
            line,
            Number(second) > 0,
            record.slice("FNA:".length + first.length + (second?.length ?? 0) + 2),
          );
        }
      }
    }
  }
  finish();
  return new Map([...files].map(([path, entries]) => [path, [...entries.values()]]));
}
