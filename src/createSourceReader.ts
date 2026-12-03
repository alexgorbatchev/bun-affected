import { API } from "typescript/async";
import { readSource } from "./readSource";
import type { IReadSource } from "./types";

export interface ISourceReader {
  /** Parses `text` as the file at `path` (relative to the project root; its extension picks the syntax) and reads it. */
  read: (path: string, text: string) => Promise<IReadSource>;
  /** Stops the parser. Reading again starts a new one. */
  close: () => Promise<void>;
}

/**
 * Reads sources with the TypeScript parser. The parser runs in a process of its own, started on the first read, so a
 * selection that judges no file never starts it.
 */
export function createSourceReader(): ISourceReader {
  let api: API | undefined;
  return {
    read: async (path, text) => {
      api ??= new API();
      const retained = await api.createSourceFile(`/${path.replace(/^\/+/, "")}`, text);
      try {
        return readSource(retained.sourceFile);
      } finally {
        await retained.dispose();
      }
    },
    close: async () => {
      const running = api;
      api = undefined;
      await running?.close();
    },
  };
}
