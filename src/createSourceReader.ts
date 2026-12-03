import { extname } from "node:path";
import { API } from "typescript/async";
import type { SourceFile } from "typescript/ast";
import { readModule } from "./readModule";
import { readSource } from "./readSource";
import type { IModuleFacts, IParsedSource } from "./types";

export interface ISourceReader {
  /**
   * Parses `text` as a file at `path` (its extension picks the syntax) and reads it both for judging its lines and for
   * the module graph. The same text with the same syntax is parsed once, wherever it is read from.
   */
  parse: (path: string, text: string) => Promise<IParsedSource>;
  /**
   * What `text` says it does as a module, from the parse {@link parse} made of it, or from a parse of its own that
   * reads nothing else: reading lines for judging costs more than parsing, and the module graph never needs them.
   */
  module: (path: string, text: string) => Promise<IModuleFacts>;
  /** Stops the parser at once and forgets what it parsed. Parsing again starts a new one. */
  close: () => Promise<void>;
}

/** Reads what is needed from a parsed source. */
type ReadTree<T> = (file: SourceFile) => T;

function keyOf(extension: string, text: string): string {
  return `${extension}:${Bun.hash(text).toString(36)}:${text.length}`;
}

/** How long the parser waits for another parse before it stops, in milliseconds. */
const IDLE_MS = 250;

/**
 * Reads sources with the TypeScript parser. The parser runs in a process of its own, started on the first parse and
 * stopped once no parse has come for a quarter of a second, so a reader nobody closes never keeps the program running.
 * What was read stays known after the parser stops. A selection parses the files it judges first, so the module graph
 * finds them parsed.
 */
export function createSourceReader(): ISourceReader {
  let api: API | undefined;
  let active = 0;
  let idle: Timer | undefined;
  const parsed = new Map<string, Promise<IParsedSource>>();
  const modules = new Map<string, Promise<IModuleFacts>>();

  const stop = async (): Promise<void> => {
    clearTimeout(idle);
    idle = undefined;
    const running = api;
    api = undefined;
    await running?.close();
  };

  const withTree = async <T>(extension: string, text: string, read: ReadTree<T>): Promise<T> => {
    clearTimeout(idle);
    active++;
    try {
      api ??= new API();
      const retained = await api.createSourceFile(`/source${extension}`, text);
      try {
        return read(retained.sourceFile);
      } finally {
        await retained.dispose();
      }
    } finally {
      active--;
      if (active === 0) {
        // The timer alone never keeps the program running: only the parser does, and this stops it.
        idle = setTimeout(stop, IDLE_MS);
        idle.unref();
      }
    }
  };

  return {
    parse: (path, text) => {
      const extension = extname(path) || ".ts";
      const key = keyOf(extension, text);
      const known = parsed.get(key);
      if (known) {
        return known;
      }
      const created = withTree(extension, text, (file) => ({ source: readSource(file), module: readModule(file) }));
      parsed.set(key, created);
      if (!modules.has(key)) {
        modules.set(
          key,
          created.then(({ module }) => module),
        );
      }
      return created;
    },
    module: (path, text) => {
      const extension = extname(path) || ".ts";
      const key = keyOf(extension, text);
      const known = modules.get(key);
      if (known) {
        return known;
      }
      const created = withTree(extension, text, readModule);
      modules.set(key, created);
      return created;
    },
    close: async () => {
      parsed.clear();
      modules.clear();
      await stop();
    },
  };
}
