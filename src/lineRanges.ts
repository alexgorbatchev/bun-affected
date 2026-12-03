/** Sorted numbers as ranges: first, last, first, last. */
export function toRanges(sorted: readonly number[]): number[] {
  const ranges: number[] = [];
  for (const value of sorted) {
    const lastAt = ranges.length - 1;
    if (ranges.length && ranges[lastAt] === value - 1) {
      ranges[lastAt] = value;
    } else {
      ranges.push(value, value);
    }
  }
  return ranges;
}

/** Whether any range of `ranges` (first, last, first, last) touches the lines from `first` to `last`. */
export function rangesOverlap(ranges: readonly number[], first: number, last: number): boolean {
  for (let at = 0; at < ranges.length; at += 2) {
    const start = ranges[at] ?? 0;
    const end = ranges[at + 1] ?? 0;
    if (start <= last && end >= first) {
      return true;
    }
  }
  return false;
}
