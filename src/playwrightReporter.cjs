const { writeFileSync } = require("node:fs");
const { relative } = require("node:path");

module.exports = class AffectedReporter {
  onBegin(config, suite) {
    this.config = config;
    this.tests = suite.allTests();
  }

  onError() {
    this.globalError = true;
  }

  onEnd(result) {
    const config = this.config;
    const tests = (this.tests ?? []).map((test) => {
      const project = test.parent.project()?.name ?? "";
      const titles = [test.title];
      for (let suite = test.parent; suite?.type === "describe"; suite = suite.parent) {
        titles.unshift(suite.title);
      }
      const file = test.location.file;
      const outcome = test.outcome();
      return {
        id: JSON.stringify([project, relative(process.cwd(), file), ...titles]),
        project,
        file,
        titles,
        durationMs: test.results.reduce((duration, result) => duration + result.duration, 0),
        diagnostic: outcome === "unexpected" ? test.results.at(-1)?.error?.message : undefined,
        relativeFile: relative(config.rootDir, file),
        outcome:
          outcome === "unexpected" ? "failed" : outcome === "expected" || outcome === "flaky" ? "passed" : "skipped",
      };
    });
    const projects = (config?.projects ?? []).map((project) => ({
      name: project.name,
      dependencies: project.dependencies,
      teardown: project.teardown,
      baseURL: project.use.baseURL,
      storageState: typeof project.use.storageState === "string" ? project.use.storageState : undefined,
    }));
    writeFileSync(
      process.env.BUN_AFFECTED_PLAYWRIGHT_REPORT,
      JSON.stringify({
        status: result.status,
        globalError: !!this.globalError,
        tests,
        projects,
        configFile: config?.configFile,
        hasWebServer: !!config?.webServer,
        setup: [config?.globalSetup, config?.globalTeardown].flat().filter(Boolean),
      }),
    );
  }

  printsToStdio() {
    return false;
  }
};
