/**
 * The name a line gives a function it keeps in a variable of the module, `const name = (…) => …` or
 * `const name = function …`, when the module does not export it. Every line counts as run once such a statement ran,
 * so the map cannot tell who called the function; the lines that use the name can.
 */
export function keptFunction(line: string): string | undefined {
  const head = /^(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s+)?/.exec(line);
  if (!head) {
    return undefined;
  }
  const name = head[1];
  const rest = line.slice(head[0].length);
  if (/^function\b/.test(rest) || /^[\w$]+\s*=>/.test(rest)) {
    return name;
  }
  if (!rest.startsWith("(")) {
    return undefined;
  }
  // The parameters end at the bracket that closes the first; an arrow must follow, with or without a return type.
  let depth = 0;
  let at = 0;
  for (; at < rest.length; at++) {
    if (rest[at] === "(") {
      depth++;
    } else if (rest[at] === ")" && --depth === 0) {
      break;
    }
  }
  return /^\)\s*(?::[^=]+)?=>/.test(rest.slice(at)) ? name : undefined;
}
