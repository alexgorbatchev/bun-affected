import type { FileContents } from "../types";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const created: string[] = [];
const CLI_PATH = join(import.meta.dir, "../cli.ts");

export interface ICliRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the command line with Bun in `cwd` and waits for it. */
export function runCli(cwd: string, args: readonly string[]): ICliRun {
  const run = Bun.spawnSync([process.execPath, CLI_PATH, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  return { exitCode: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

export interface IFixtureRepo {
  root: string;
  /** Runs git and returns what it printed; fails the test when git fails. */
  git: (...args: string[]) => string;
  write: (path: string, content: string) => void;
  remove: (path: string) => void;
  /** Stages everything and commits; returns the new commit. */
  commit: (message: string) => string;
  head: () => string;
  /** Points `origin/main` at `commit`, as a fetch would. */
  setOriginMain: (commit: string) => void;
}

/** A temporary folder that is not a git repository. */
export function createTempFolder(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bun-affected-test-")));
  created.push(root);
  return root;
}

/** Removes every repository created since the last call. */
export function removeFixtureRepos(): void {
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A temporary git repository on `main` with `files` committed and `origin/main` at that commit. */
export function createFixtureRepo(files: FileContents): IFixtureRepo {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bun-affected-test-")));
  created.push(root);
  const git = (...args: string[]): string => {
    const run = Bun.spawnSync(
      ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    if (run.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${run.stderr.toString()}`);
    }
    return run.stdout.toString().trim();
  };
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const repo: IFixtureRepo = {
    root,
    git,
    write,
    remove: (path) => rmSync(join(root, path), { force: true }),
    commit: (message) => {
      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", message);
      return git("rev-parse", "HEAD");
    },
    head: () => git("rev-parse", "HEAD"),
    setOriginMain: (commit) => {
      git("update-ref", "refs/remotes/origin/main", commit);
    },
  };
  git("init", "-q", "-b", "main");
  for (const [path, content] of Object.entries(files)) {
    write(path, content);
  }
  repo.setOriginMain(repo.commit("initial"));
  return repo;
}

/** Whether a path exists in a fixture repository's working tree. */
export function existsInRepo(repo: IFixtureRepo, path: string): boolean {
  return existsSync(join(repo.root, path));
}
