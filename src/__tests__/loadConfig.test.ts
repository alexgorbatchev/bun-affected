import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { defineConfig, loadConfig } from "../loadConfig";
import { findEverything } from "../findEverything";
import { selectAffected } from "../selectAffected";
import { fixture_linkedProject } from "./fixtures";
import { createFixtureRepo, removeFixtureRepos } from "./helpers";

type WrongConfigCase = [name: string, config: Record<string, unknown>, message: string];

afterEach(removeFixtureRepos);

describe("reading the configuration", () => {
  test("without a configuration the defaults apply", async () => {
    const repo = createFixtureRepo({});

    const config = await loadConfig(repo.root);

    expect(config.tests).toEqual([
      "**/*.{test,spec}.{ts,tsx,js,jsx,mjs,cjs,mts,cts}",
      "**/*_{test,spec}.{ts,tsx,js,jsx,mjs,cjs,mts,cts}",
    ]);
    expect(config.sourceRoots).toEqual(["."]);
    expect(config.everything.map(({ match }) => match)).toEqual([
      ["package.json", "bun.lock", "bun.lockb", "bunfig.toml", "tsconfig*.json"],
    ]);
    expect(config.mapDir).toBe(join(repo.root, ".cache/bun-affected"));
    expect(config.base).toBeUndefined();
    expect(config.map).toEqual({
      keep: 12,
      ancestors: 400,
      runTwiceSeconds: 20,
      maxRunSeconds: 1800,
      timeoutMs: 30_000,
    });
  });

  test("a configuration file sets every option and counts itself among the paths that select everything", async () => {
    const repo = createFixtureRepo({
      "bun-affected.config.ts": `export default {
  tests: ["spec/**/*.spec.ts"],
  sourceRoots: ["src", "lib"],
  everything: [{ match: [/^shared\\//, "!shared/notes.md"], reason: "shared code", scriptsByLines: true, otherReason: "shared data" }],
  mapDir: ".maps",
  base: "origin/develop",
  map: { keep: 3, ancestors: 50, runTwiceSeconds: 5, maxRunSeconds: 1800, timeoutMs: 1000 },
};
`,
    });

    const config = await loadConfig(repo.root);

    expect(config.tests).toEqual(["spec/**/*.spec.ts"]);
    expect(config.sourceRoots).toEqual(["src", "lib"]);
    expect(config.mapDir).toBe(join(repo.root, ".maps"));
    expect(config.base).toBe("origin/develop");
    expect(config.map).toEqual({ keep: 3, ancestors: 50, runTwiceSeconds: 5, maxRunSeconds: 1800, timeoutMs: 1000 });
    expect(findEverything(config.everything, "bun-affected.config.ts", false)).toEqual({
      path: "bun-affected.config.ts",
      what: "the bun-affected configuration",
    });
    expect(findEverything(config.everything, "package.json", false)).toBeUndefined();
  });

  test("a bun-affected key in package.json is read when there is no configuration file", async () => {
    const repo = createFixtureRepo({
      "package.json": JSON.stringify({
        name: "fixture",
        "bun-affected": { tests: "spec/**/*.ts", mapDir: "/var/maps" },
      }),
    });

    const config = await loadConfig(repo.root);

    expect(config.tests).toEqual(["spec/**/*.ts"]);
    expect(config.mapDir).toBe("/var/maps");
    expect(config.configPath).toBeUndefined();
  });

  test("values given by the caller replace those of the file, key by key", async () => {
    const repo = createFixtureRepo({
      "package.json": JSON.stringify({
        "bun-affected": { sourceRoots: ["src"], base: "origin/develop", map: { keep: 3, timeoutMs: 10 } },
      }),
    });

    const config = await loadConfig(repo.root, { base: "origin/release", map: { keep: 7 } });

    expect(config.sourceRoots).toEqual(["src"]);
    expect(config.base).toBe("origin/release");
    expect(config.map).toEqual({ keep: 7, ancestors: 400, runTwiceSeconds: 20, maxRunSeconds: 1800, timeoutMs: 10 });
  });

  test("defineConfig returns the configuration it is given", () => {
    expect(defineConfig({ tests: "spec/**/*.ts" })).toEqual({ tests: "spec/**/*.ts" });
  });

  test("a change to the configuration file selects every test", async () => {
    const repo = createFixtureRepo({ ...fixture_linkedProject, "bun-affected.config.ts": "export default {};\n" });
    repo.write("bun-affected.config.ts", "export default { sourceRoots: ['src'] };\n");

    const result = await selectAffected({ root: repo.root, mode: "imports" });

    expect(result.files).toHaveLength(result.total);
    expect(result.everything).toEqual([{ path: "bun-affected.config.ts", what: "the bun-affected configuration" }]);
  });
});

describe("a configuration that is wrong", () => {
  const cases: WrongConfigCase[] = [
    [
      "an unknown key",
      { tset: 1 },
      'unknown key "tset" in the configuration; known keys: tests, sourceRoots, everything, mapDir, base, map',
    ],
    ["tests that are not globs", { tests: 3 }, "tests must be a glob or a list of globs"],
    ["source roots that are not a list", { sourceRoots: "src" }, "sourceRoots must be a list of folders"],
    ["everything that is not a list", { everything: {} }, "everything must be a list of rules"],
    ["a map folder that is not a folder", { mapDir: 1 }, "mapDir must be a folder"],
    ["a base that is not a ref", { base: 1 }, "base must be a ref"],
    [
      "a rule that is not an object",
      { everything: ["package.json"] },
      'everything[0] must be an object with "match" and "reason"',
    ],
    [
      "a rule with an unknown key",
      { everything: [{ match: "a", reason: "b", why: "c" }] },
      'unknown key "why" in everything[0]; known keys: match, reason, scriptsByLines, otherReason',
    ],
    [
      "a rule without a match",
      { everything: [{ reason: "b" }] },
      "everything[0].match must be a glob, a regular expression or a non-empty list of them",
    ],
    [
      "a rule without a reason",
      { everything: [{ match: "a", reason: "" }] },
      "everything[0].reason must be a non-empty string",
    ],
    [
      "a scriptsByLines that is not a boolean",
      { everything: [{ match: "a", reason: "b", scriptsByLines: 1 }] },
      "everything[0].scriptsByLines must be a boolean",
    ],
    [
      "an otherReason that is not text",
      { everything: [{ match: "a", reason: "b", otherReason: 1 }] },
      "everything[0].otherReason must be a string",
    ],
    ["a map setting that is not an object", { map: 1 }, "map must be an object"],
    ["a map count that is negative", { map: { keep: -1 } }, "map.keep must be a non-negative number"],
    [
      "an unknown map setting",
      { map: { size: 1 } },
      'unknown key "size" in map; known keys: keep, ancestors, runTwiceSeconds, maxRunSeconds, timeoutMs',
    ],
  ];

  test.each(cases)("%s is refused with a message that names it", async (_name, config, message) => {
    const repo = createFixtureRepo({ "package.json": JSON.stringify({ "bun-affected": config }) });

    const run = loadConfig(repo.root);

    await expect(run).rejects.toThrow(new Error(`${join(repo.root, "package.json")} (bun-affected): ${message}`));
  });

  test("a configuration that is not an object is refused", async () => {
    const repo = createFixtureRepo({ "package.json": JSON.stringify({ "bun-affected": [] }) });

    const run = loadConfig(repo.root);

    await expect(run).rejects.toThrow(
      new Error(`${join(repo.root, "package.json")} (bun-affected): the configuration must be an object`),
    );
  });

  test("a configuration file without a default export is refused", async () => {
    const repo = createFixtureRepo({ "bun-affected.config.ts": "export const config = {};\n" });

    const run = loadConfig(repo.root);

    await expect(run).rejects.toThrow(
      new Error(
        `${join(repo.root, "bun-affected.config.ts")}: the configuration file must export its configuration as the default export`,
      ),
    );
  });
});
