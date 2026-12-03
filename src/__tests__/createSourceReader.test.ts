import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTempFolder, removeFixtureRepos } from "./helpers";

afterEach(removeFixtureRepos);

const READER_PATH = join(import.meta.dir, "../createSourceReader.ts");

describe("a source reader", () => {
  test("nobody closes lets the program end once it has been idle", () => {
    const folder = createTempFolder();
    const script = join(folder, "unclosed.ts");
    writeFileSync(
      script,
      `import { createSourceReader } from ${JSON.stringify(READER_PATH)};\n` +
        `const reader = createSourceReader();\n` +
        `const parsed = await reader.parse("a.ts", "export const a = 1;\\n");\n` +
        `console.log(parsed.module.imports.length);\n`,
    );

    const run = Bun.spawnSync([process.execPath, script], { stdout: "pipe", stderr: "pipe", timeout: 15_000 });

    expect({ exitCode: run.exitCode, stdout: run.stdout.toString() }).toEqual({ exitCode: 0, stdout: "0\n" });
  });
});
