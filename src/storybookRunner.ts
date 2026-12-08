import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isRecord, isStringList } from "./isRecord";

interface IRunnerInput {
  url: string;
  configDir: string;
  timeout?: number;
  workers?: number;
  ids?: string[];
  tags?: IRunnerConfig["tags"];
  isolation?: "story" | "component";
}

interface IRunnerConfig {
  coverageDirectory?: string;
  launchOptions?: Record<string, unknown>;
  tags?: { include?: string[]; exclude?: string[]; skip?: string[] };
  preVisit?: (...args: unknown[]) => unknown;
  postVisit?: (...args: unknown[]) => unknown;
  preRender?: (...args: unknown[]) => unknown;
  postRender?: (...args: unknown[]) => unknown;
  errorMessageFormatter?: (error: string) => string;
  getHttpHeaders?: (url: string) => Promise<Record<string, string>>;
}

interface IStoryResult {
  story: { id: string };
  error?: string;
  duration?: number;
}

interface IRunner {
  getTestRunnerConfig: (dir: string) => Promise<IRunnerConfig>;
  runStories: (options: Record<string, unknown>) => Promise<IStoryResult[]>;
}

const [, , runner, argsFile, reportFile, checkpointFile] = process.argv;
if (!runner || !argsFile || !reportFile) {
  throw new Error("Expected Storybook runner, input and report paths.");
}
const args = (await Bun.file(argsFile).json()) as IRunnerInput;
const { getTestRunnerConfig, runStories } = (await import(pathToFileURL(runner).href)) as IRunner;
const config = await getTestRunnerConfig(args.configDir);
const includeTags = args.tags?.include ?? config.tags?.include;
const excludeTags = args.tags?.exclude ?? config.tags?.exclude;
const skipTags = args.tags?.skip ?? config.tags?.skip;

const base = new URL(args.url);
const index = new URL("index.json", base);

if (args.ids) {
  const ids = new Set(args.ids);
  const fetch = globalThis.fetch;
  // The installed runner reads index.json once before setup. Give it exactly the requested IDs
  // while preserving the consumer's URL, browser, hooks and authenticated request.
  globalThis.fetch = new Proxy(fetch, {
    apply: async (original, receiver, [input, init]: Parameters<typeof fetch>) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const response = (await Reflect.apply(original, receiver, [input, init])) as Response;
      if (url !== index.href || !response.ok) return response;
      globalThis.fetch = fetch;
      const data: unknown = await response.json();
      if (!isRecord(data) || !isRecord(data["entries"])) {
        throw new Error("Expected a Storybook index with entries.");
      }
      const entries = Object.entries(data["entries"]).filter(
        ([, entry]) =>
          isRecord(entry) && entry["type"] === "story" && typeof entry["id"] === "string" && ids.has(entry["id"]),
      );
      if (entries.length !== ids.size) throw new Error("The Storybook index changed before the batch could run.");
      return Response.json({ ...data, entries: Object.fromEntries(entries) });
    },
  });
  const started = new Set<string>();
  const observed = new Set<string>();
  const caught = new Set<string>();
  const report = ({ story, error, duration }: IStoryResult) => ({
    id: story.id,
    durationMs: duration,
    diagnostic: error,
    isInfrastructureFailure:
      error === undefined ? undefined : !started.has(story.id) || observed.has(story.id) || !caught.has(error),
    outcome: error === undefined ? "passed" : "failed",
  });
  const results = await runStories({
    ...config,
    // Keep a process supervisor's SIGTERM observable. Playwright would otherwise close the browser
    // first and turn the in-flight story into an infrastructure error during cancellation.
    launchOptions: { ...config.launchOptions, handleSIGTERM: false },
    url: args.url,
    timeout: args.timeout,
    workers: args.workers,
    isolation: args.isolation,
    includeTags,
    excludeTags,
    skipTags,
    onStoryResult:
      checkpointFile && !config.coverageDirectory
        ? (result: IStoryResult) => appendFileSync(checkpointFile, `${JSON.stringify(report(result))}\n`)
        : undefined,
    async preVisit(page: unknown, story: IStoryResult["story"]) {
      await (config.preVisit ?? config.preRender)?.(page, story);
      started.add(story.id);
    },
    async postVisit(page: unknown, story: IStoryResult["story"]) {
      observed.add(story.id);
      await (config.postVisit ?? config.postRender)?.(page, story);
    },
    errorMessageFormatter(error: string) {
      const output = config.errorMessageFormatter?.(error) ?? error;
      if (error.startsWith("evaluate: Error: ")) caught.add(output);
      return output;
    },
  });
  await Bun.write(reportFile, JSON.stringify(results.map(report)));
} else {
  const headers = await config.getHttpHeaders?.(base.href);
  const response = await fetch(index, {
    headers,
    signal: AbortSignal.timeout(args.timeout ?? 15000),
  });
  if (!response.ok) {
    throw new Error(`Storybook index request failed: ${response.status}`);
  }
  const data: unknown = await response.json();
  if (!isRecord(data) || !isRecord(data["entries"])) {
    throw new Error("Expected a Storybook index with entries.");
  }
  const stories = Object.values(data["entries"]).flatMap((entry) => {
    if (!isRecord(entry) || entry["type"] !== "story") return [];
    const { id, title, name, importPath, exportName, rawComponentPath, componentPath } = entry;
    if (typeof id !== "string" || typeof title !== "string" || typeof name !== "string") {
      throw new Error("Invalid Storybook index entry.");
    }
    const tags = isStringList(entry["tags"]) ? entry["tags"] : [];
    if (
      skipTags?.some((tag) => tags.includes(tag)) ||
      (includeTags?.length && !includeTags.some((tag) => tags.includes(tag))) ||
      excludeTags?.some((tag) => tags.includes(tag))
    ) {
      return [];
    }
    return [
      {
        id,
        title,
        name,
        importPath: typeof importPath === "string" ? importPath : undefined,
        exportName: typeof exportName === "string" ? exportName : undefined,
        rawComponentPath:
          typeof rawComponentPath === "string"
            ? rawComponentPath
            : typeof componentPath === "string"
              ? componentPath
              : undefined,
        tags,
      },
    ];
  });
  await Bun.write(reportFile, JSON.stringify(stories));
}
