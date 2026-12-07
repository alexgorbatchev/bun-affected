import { afterEach, expect, test } from "bun:test";
import { createStorybookAdapter } from "../createStorybookAdapter";
import { planAdapterRun } from "../planAdapterRun";
import { runAdapterTests } from "../runAdapterTests";
import { createFixtureRepo, removeFixtureRepos } from "./helpers";

afterEach(removeFixtureRepos);

const stories = ["first", "second"].map((id) => ({
  type: "story",
  id: `demo--${id}`,
  title: "Demo",
  name: "Same visible name",
  importPath: "./src/demo.stories.ts",
  exportName: id,
  tags: ["test"],
}));

function source(first: string, second: string) {
  return [
    'import { a } from "./a";',
    'import { b } from "./b";',
    'export default { title: "Demo" };',
    `export const first = { play: () => ${first} };`,
    `export const second = { play: () => ${second} };`,
  ].join("\n");
}

test("batches exact IDs and separates quiet same-file stories, decorators, and open imports", async () => {
  const pkg = "node_modules/@alexgorbatchev/storybook-test-runner-bun";
  const repo = createFixtureRepo({
    ".gitignore": ".cache/\nnode_modules/\n",
    ".storybook/preview.ts": 'export { decorator as default } from "./decorator";',
    ".storybook/decorator.ts": "export const decorator = 1;",
    "src/a.ts": "export const a = ([1, 2] as const);",
    "src/b.ts": "export const b = 1;",
    "src/demo.stories.ts": source("a", "b"),
  });
  repo.write(`${pkg}/package.json`, '{"main":"index.ts","version":"1.0.5"}');
  repo.write(
    `${pkg}/index.ts`,
    [
      'export async function getTestRunnerConfig() { return { tags: { include: ["test"] } }; }',
      "export async function runStories({ url }) {",
      '  const { entries } = await (await fetch(new URL("index.json", url))).json();',
      "  return Object.values(entries).map((story) => ({ story }));",
      "}",
    ].join("\n"),
  );
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      Response.json({
        entries: Object.fromEntries(
          [...stories, { ...stories[0], id: "untagged", tags: [] }].map((story) => [story.id, story]),
        ),
      }),
  });
  try {
    const root = repo.root;
    const adapter = createStorybookAdapter({ root, url: server.url.href });
    const options = { root, adapter };
    const selected = async () => (await planAdapterRun(options)).selected.map(({ id }) => id);
    const initial = await runAdapterTests(options);
    expect(initial.results).toEqual([
      { id: "demo--first", outcome: "passed" },
      { id: "demo--second", outcome: "passed" },
    ]);
    expect(initial.exitCode).toBe(0);
    expect(await selected()).toEqual([]);

    repo.write("src/a.ts", "export const a = 2;");
    expect(await selected()).toEqual(["demo--first"]);
    expect((await runAdapterTests(options)).results).toEqual([{ id: "demo--first", outcome: "passed" }]);
    repo.write("src/demo.stories.ts", source("a", "b + 1"));
    expect(await selected()).toEqual(["demo--second"]);
    await runAdapterTests(options);

    repo.write(".storybook/decorator.ts", "export const decorator = 2;");
    expect(await selected()).toEqual(["demo--first", "demo--second"]);
    await runAdapterTests(options);

    repo.write("src/demo.stories.ts", source("a", 'import(window.name || "./b")'));
    const open = await planAdapterRun(options);
    expect(open.selected).toMatchObject([
      {
        id: "demo--second",
        file: "src/demo.stories.ts",
        title: "Demo",
        name: "Same visible name",
        reason: "unresolved-inputs",
      },
    ]);
  } finally {
    await server.stop(true);
  }
}, 30_000);
