// Git operations Banyan performs itself: checking a registered repository, cloning an address,
// and creating or finding the worktree of a session. All calls are asynchronous so that a slow
// repository never blocks the workbench.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

export class GitError extends Error {
  constructor(message: string) {
    super(message);
  }
}

async function git(args: string[], opts: { cwd?: string; timeout?: number } = {}): Promise<string> {
  try {
    const { stdout } = await execFileP("git", ["-c", "safe.directory=*", ...args], {
      cwd: opts.cwd,
      timeout: opts.timeout ?? 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  } catch (e) {
    const err = e as { stderr?: string; killed?: boolean; code?: number | string; message?: string };
    if (err.killed) throw new GitError(`git ${args[0]} 超时`);
    const detail = (err.stderr ?? "").trim().split("\n").filter((l) => !l.startsWith("warning:"))[0] ?? "";
    throw new GitError(detail || `git ${args.join(" ")} 失败`);
  }
}

/** Turns a commit-ish into a short, human-readable hash. */
export function shortCommit(commit: string | null | undefined): string {
  return commit ? commit.slice(0, 8) : "—";
}

export function repoBasename(location: string): string {
  // A query or fragment belongs to an address with a scheme. In a local path "?" and "#" are
  // ordinary characters (`/srv/repos/c#/tool.git` is a repository named tool).
  const address = location.includes("://") ? location.replace(/[?#].*$/, "") : location;
  const clean = address.replace(/\/+$/, "").replace(/\.git$/i, "");
  const last = clean.split(/[/:\\]/).filter(Boolean).at(-1) ?? "";
  // Nothing to show a person by, e.g. "?" or "?x#y".
  return /[\p{L}\p{N}]/u.test(last) ? last : "repo";
}

/**
 * One key per repository address: its host and path, without protocol, user or `.git`, so that
 * the forms Git accepts for one repository all give the same key. A local path is keyed as
 * `path/<path>`. Addresses that are not addresses, or not paths, keep their whole text.
 */
export function repoKey(address: string): string {
  const a = address.trim().replace(/\/+$/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  if (/^file:\/\//i.test(a)) return `path/${a.replace(/^file:\/\//i, "")}`;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(a)) {
    try {
      const u = new URL(a);
      // A default port does not tell repositories apart; another port does.
      const port = u.protocol === "ssh:" && u.port === "22" ? "" : u.port ? `:${u.port}` : "";
      // Percent-encoded and plain paths name the same repository.
      const path = decodeURIComponent(u.pathname).replace(/^\/+/, "");
      return `${u.hostname.toLowerCase()}${port}/${path}`;
    } catch {
      /* not a URL after all: fall through */
    }
  }
  const scp = /^[^@/]+@([^:/]+):(.+)$/.exec(a);
  if (scp) return `${scp[1]!.toLowerCase()}/${scp[2]!.replace(/^\/+/, "")}`;
  return `path/${a}`;
}

/** The addresses a repository's remotes point to. */
export async function remoteUrls(repo: string): Promise<string[]> {
  const names = (await git(["remote"], { cwd: repo })).split("\n").map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const name of names) {
    out.push(...(await git(["remote", "get-url", "--all", name], { cwd: repo })).split("\n").map((s) => s.trim()).filter(Boolean));
  }
  return out;
}

/** The address as git would use it, after `insteadOf` rewrites. Makes no network request. */
export async function effectiveAddress(cwd: string | undefined, address: string): Promise<string> {
  try {
    return (await git(["ls-remote", "--get-url", "--", address], { cwd })).trim() || address;
  } catch {
    return address;
  }
}

/** The canonical root of an existing, non-bare Git repository. */
export async function repoRoot(path: string): Promise<string> {
  const abs = await realpath(path).catch(() => {
    throw new GitError(`目录不存在：${path}`);
  });
  if (!(await stat(abs)).isDirectory()) throw new GitError(`不是目录：${path}`);
  const bare = await git(["rev-parse", "--is-bare-repository"], { cwd: abs }).catch((e: Error) => {
    throw new GitError(`${path} 不是 Git 仓库（${e.message}）`);
  });
  if (bare.trim() === "true") throw new GitError(`${path} 是裸仓库；请登记带工作目录的仓库`);
  return realpath((await git(["rev-parse", "--show-toplevel"], { cwd: abs })).trim());
}

export async function headCommit(repo: string): Promise<string> {
  try {
    return (await git(["rev-parse", "--verify", "HEAD"], { cwd: repo })).trim();
  } catch {
    throw new GitError("仓库还没有任何提交，无法创建功能分支");
  }
}

/** Resolves a branch, tag or commit to the commit it names. */
export async function resolveCommit(repo: string, ref: string): Promise<string> {
  try {
    return (await git(["rev-parse", "--verify", `${ref}^{commit}`], { cwd: repo })).trim();
  } catch {
    throw new GitError(`找不到提交或分支：${ref}`);
  }
}

/** What a session has made in its worktree since the commit it started from. */
export interface SessionWork {
  /** Commits since the base, newest first (at most `COMMITS_SHOWN`). */
  commits: { hash: string; subject: string }[];
  /** How many commits there are since the base, even when not all are listed. */
  ahead: number;
  /** `git status --porcelain` lines: two status letters and the path. */
  uncommitted: string[];
  head: string;
}

const COMMITS_SHOWN = 50;

/** The commits since `base` and the uncommitted changes of a worktree; null when it is not one. */
export async function sessionWork(path: string, base: string): Promise<SessionWork | null> {
  if (!existsSync(join(path, ".git"))) return null;
  try {
    const [log, count, status, head] = await Promise.all([
      git(["log", `--max-count=${COMMITS_SHOWN}`, "--format=%H%x00%s", `${base}..HEAD`], { cwd: path }),
      git(["rev-list", "--count", `${base}..HEAD`], { cwd: path }),
      git(["status", "--porcelain"], { cwd: path, timeout: 60_000 }),
      git(["rev-parse", "HEAD"], { cwd: path }),
    ]);
    const commits = log
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash, subject] = line.split("\0");
        return { hash: hash!, subject: subject ?? "" };
      });
    const ahead = Number(count.trim());
    return { commits, ahead: Number.isFinite(ahead) ? ahead : commits.length, uncommitted: status.split("\n").filter(Boolean), head: head.trim() };
  } catch {
    return null;
  }
}

/** Paths with uncommitted changes in a worktree (empty when clean or not a worktree). */
export async function uncommittedFiles(path: string): Promise<string[]> {
  if (!existsSync(join(path, ".git"))) return [];
  try {
    const out = await git(["status", "--porcelain"], { cwd: path, timeout: 60_000 });
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => line.slice(3).trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function branchExists(repo: string, branch: string): Promise<boolean> {
  try {
    await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: repo });
    return true;
  } catch {
    return false;
  }
}

/** A branch name git accepts, or a message saying why it does not. */
export async function checkBranchName(branch: string): Promise<string | null> {
  if (!branch) return "分支名不能为空";
  try {
    await git(["check-ref-format", "--branch", branch]);
    return null;
  } catch (e) {
    return `不能作为分支名：${branch}（${(e as Error).message}）`;
  }
}

/** Letters and digits of a title, lower-cased and joined by dashes, e.g. "add-export". */
export function branchSlug(text: string): string {
  return text
    .normalize("NFKD")
    // The combining marks the decomposition leaves behind: naïve -> naive, İstanbul -> Istanbul.
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
}

/**
 * Creates a worktree with a new branch at the repository's current HEAD. The branch must not
 * exist yet and the directory must not exist.
 */
export async function addWorktree(repo: string, path: string, branch: string): Promise<string> {
  return addWorktreeAt(repo, path, branch, "HEAD");
}

/** Creates a worktree with a new branch at a given commit-ish. */
export async function addWorktreeAt(repo: string, path: string, branch: string, commit: string): Promise<string> {
  try {
    await git(["worktree", "add", "-q", "-b", branch, path, commit], { cwd: repo, timeout: 10 * 60_000 });
  } catch (e) {
    await rm(path, { recursive: true, force: true });
    throw e instanceof GitError ? e : new GitError((e as Error).message);
  }
  return headCommit(path);
}

/** Checks out an existing branch into a new worktree directory (the directory must not exist). */
export async function checkoutWorktree(repo: string, path: string, branch: string): Promise<void> {
  try {
    await git(["worktree", "add", "-q", path, branch], { cwd: repo, timeout: 10 * 60_000 });
  } catch (e) {
    await rm(path, { recursive: true, force: true });
    throw e instanceof GitError ? e : new GitError((e as Error).message);
  }
}

export async function clone(address: string, dir: string): Promise<void> {
  try {
    await git(["clone", "-q", "--", address, dir], { timeout: 20 * 60_000 });
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e instanceof GitError ? new GitError(`克隆失败：${e.message}`) : new GitError(`克隆失败：${(e as Error).message}`);
  }
}
