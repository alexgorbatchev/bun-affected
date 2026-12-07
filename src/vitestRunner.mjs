import { readFile, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { pathToFileURL } from "node:url";

const [runner, argsFile, reportFile] = process.argv.slice(2);
const args = JSON.parse(await readFile(argsFile, "utf8"));
const root = process.cwd();
const { createVitest } = await import(pathToFileURL(runner).href);
const vitest = await createVitest("test", {
  root,
  config: args.config,
  watch: false,
  run: true,
});
const idOf = (project, file, pool) => JSON.stringify([project.name, relative(root, file), pool]);
try {
  const specs = await vitest.globTestSpecifications();
  const files = specs.map(({ project, moduleId, pool }) => ({
    id: idOf(project, moduleId, pool),
    file: moduleId,
    project: project.name,
    setup: [...project.config.setupFiles, ...project.config.globalSetup],
    config: project.vite.config.configFileDependencies,
    hasAliases: project.vite.config.resolve.alias.some(
      ({ replacement }) => !/\/vite\/dist\/client\/(?:env|client)\.mjs$/u.test(replacement),
    ),
  }));
  let results;
  let wasInterrupted;
  if (args.ids) {
    if (typeof vitest.standalone === "function") {
      await vitest.standalone();
    } else {
      await vitest.init();
    }
    const wanted = new Set(args.ids);
    const selected = specs.filter(({ project, moduleId, pool }) => wanted.has(idOf(project, moduleId, pool)));
    const result = await vitest.runTestSpecifications(selected);
    const specIds = new Map(
      selected.map((spec) => [spec.testModule?.id, idOf(spec.project, spec.moduleId, spec.pool)]),
    );
    results = result.testModules.flatMap((module) => {
      const id = specIds.get(module.id);
      const state = module.state();
      if (!id) return [];
      const outcomes = [...module.children.allTests()].map((test) => test.result().state);
      return [
        {
          id,
          durationMs: module.diagnostic().duration,
          diagnostic:
            state === "failed"
              ? module
                  .errors()
                  .map(({ message }) => message)
                  .join("\n") || undefined
              : undefined,
          outcome:
            state === "failed"
              ? "failed"
              : state === "passed" && outcomes.length && outcomes.every((outcome) => outcome === "passed")
                ? "passed"
                : "skipped",
        },
      ];
    });
    wasInterrupted = result.unhandledErrors.length > 0 || results.length !== wanted.size;
    if (wasInterrupted || results.some(({ outcome }) => outcome !== "passed")) process.exitCode = 1;
  }
  await writeFile(reportFile, JSON.stringify({ files, results, wasInterrupted }));
} finally {
  await vitest.close();
}
