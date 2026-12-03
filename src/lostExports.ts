const EXPORTED =
  /^export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?|const|let|var|class|enum)\s+([\w$]+)|^export\s*\{([^}]*)\}/gm;

function exportedNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const match of text.matchAll(EXPORTED)) {
    if (match[1]) {
      names.add(match[1]);
      continue;
    }
    for (const part of (match[2] ?? "").split(",")) {
      const name = part
        .trim()
        .split(/\s+as\s+/)
        .at(-1);
      if (name && !name.startsWith("type ")) {
        names.add(name);
      }
    }
  }
  return names;
}

/**
 * Names `old` exports as values that `now` no longer does. A module that imports such a name fails to load, so the
 * loss reaches every test that loaded the file, whether or not it ran the code behind the name.
 */
export function lostExports(old: string, now: string): string[] {
  const is = exportedNames(now);
  return [...exportedNames(old)].filter((name) => !is.has(name)).sort();
}
