import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { run } from "./exec.ts";
import { readJson, writeJson } from "./store.ts";
import { worktreesDir, worktreesIndexFile } from "./paths.ts";

export interface WorktreeEntry {
  repoPath: string;
  number: number;
  path: string;
  createdAt: number;
}

export type WorktreeState = "clean" | "local-changes" | "missing";

export interface WorktreeStatus {
  path: string;
  state: WorktreeState;
  headSha?: string;
  dirty: boolean;
  aheadOfRemote: number;
}

export interface EnsureWorktreeInput {
  repoPath: string;
  number: number;
  fetchRef: string;
  baseRefName: string;
}

export function worktreeKey(repoPath: string, number: number): string {
  return `${repoPath}#${number}`;
}

export function worktreePathFor(repoPath: string, number: number): string {
  const slug = `${basename(repoPath).replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 40)}-${createHash("sha1").update(repoPath).digest("hex").slice(0, 6)}`;
  return join(worktreesDir(), slug, `pr-${number}`);
}

const repoLocks = new Map<string, Promise<unknown>>();

function withRepoLock<T>(repoPath: string, task: () => Promise<T>): Promise<T> {
  const previous = repoLocks.get(repoPath) ?? Promise.resolve();
  const next = previous.then(task, task);
  repoLocks.set(repoPath, next.catch(() => undefined));
  return next;
}

let indexChain: Promise<void> = Promise.resolve();

function withIndexLock<T>(task: () => Promise<T>): Promise<T> {
  const next = indexChain.then(task, task);
  indexChain = next.then(() => undefined, () => undefined);
  return next;
}

async function readIndex(): Promise<WorktreeEntry[]> {
  return readJson<WorktreeEntry[]>(worktreesIndexFile(), []);
}

async function upsertEntry(entry: WorktreeEntry): Promise<void> {
  await withIndexLock(async () => {
    const entries = await readIndex();
    const next = entries.filter((item) => item.path !== entry.path && worktreeKey(item.repoPath, item.number) !== worktreeKey(entry.repoPath, entry.number));
    next.push(entry);
    await writeJson(worktreesIndexFile(), next);
  });
}

async function removeEntry(path: string): Promise<void> {
  await withIndexLock(async () => {
    const entries = await readIndex();
    const next = entries.filter((item) => item.path !== path);
    if (next.length !== entries.length) await writeJson(worktreesIndexFile(), next);
  });
}

export async function listWorktrees(): Promise<WorktreeEntry[]> {
  return readIndex();
}

async function git(cwd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return run("git", ["-C", cwd, ...args], { timeoutMs: 30_000 });
}

async function probeStatus(repoPath: string, path: string, remoteSha?: string): Promise<WorktreeStatus> {
  if (!existsSync(path)) return { path, state: "missing", dirty: false, aheadOfRemote: 0 };
  const inside = await git(path, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return { path, state: "missing", dirty: false, aheadOfRemote: 0 };
  const status = await git(path, ["status", "--porcelain"]);
  const dirty = status.code === 0 && status.stdout.trim() !== "";
  const head = await git(path, ["rev-parse", "HEAD"]);
  const headSha = head.code === 0 ? head.stdout.trim() : undefined;
  let aheadOfRemote = 0;
  if (remoteSha !== undefined && remoteSha !== "" && headSha !== undefined) {
    const count = await git(path, ["rev-list", "--count", `${remoteSha}..HEAD`]);
    if (count.code === 0) aheadOfRemote = Number(count.stdout.trim()) || 0;
  }
  const state: WorktreeState = dirty || aheadOfRemote > 0 ? "local-changes" : "clean";
  return { path, state, ...(headSha === undefined ? {} : { headSha }), dirty, aheadOfRemote };
}

/** Create or refresh the PR worktree. Never discards uncommitted edits or unpushed commits. */
export async function ensureWorktree(input: EnsureWorktreeInput): Promise<{ status: WorktreeStatus; headSha: string }> {
  const { repoPath, number, fetchRef, baseRefName } = input;
  const path = worktreePathFor(repoPath, number);
  return withRepoLock(repoPath, async () => {
    const fetch = await git(repoPath, ["fetch", "origin", fetchRef]);
    if (fetch.code !== 0) {
      throw new Error(`Could not fetch ${fetchRef}: ${(fetch.stderr || fetch.stdout).trim().slice(0, 300)}`);
    }
    const headResult = await git(repoPath, ["rev-parse", "FETCH_HEAD"]);
    if (headResult.code !== 0) throw new Error("Could not resolve fetched PR head.");
    const head = headResult.stdout.trim();
    // Base branch makes `git diff origin/<base>...HEAD` work inside the worktree; best effort.
    await git(repoPath, ["fetch", "origin", baseRefName]).catch(() => undefined);

    const existing = await probeStatus(repoPath, path, head);
    if (existing.state !== "missing") {
      if (existing.state === "clean") {
        if (existing.headSha !== head) {
          const checkout = await git(path, ["checkout", "--detach", "-f", head]);
          if (checkout.code !== 0) throw new Error(`Could not update worktree: ${(checkout.stderr || checkout.stdout).trim().slice(0, 200)}`);
        }
        await upsertEntry({ repoPath, number, path, createdAt: Date.now() });
        const refreshed = await probeStatus(repoPath, path, head);
        return { status: { ...refreshed, state: "clean", headSha: head }, headSha: head };
      }
      // Local edits or unpushed commits: keep them and tell the caller.
      return { status: existing, headSha: existing.headSha ?? head };
    }

    const added = await git(repoPath, ["worktree", "add", "--detach", path, head]);
    if (added.code !== 0) {
      await git(repoPath, ["worktree", "prune"]);
      const retry = await git(repoPath, ["worktree", "add", "--detach", path, head]);
      if (retry.code !== 0) {
        throw new Error(`Could not create worktree: ${(retry.stderr || retry.stdout).trim().slice(0, 300)}`);
      }
    }
    await upsertEntry({ repoPath, number, path, createdAt: Date.now() });
    return { status: { path, state: "clean", headSha: head, dirty: false, aheadOfRemote: 0 }, headSha: head };
  });
}

export async function getWorktreeStatus(repoPath: string, number: number, remoteSha?: string): Promise<WorktreeStatus> {
  return probeStatus(repoPath, worktreePathFor(repoPath, number), remoteSha);
}

export async function discardWorktree(repoPath: string, number: number): Promise<{ removed: boolean }> {
  const path = worktreePathFor(repoPath, number);
  return withRepoLock(repoPath, async () => {
    if (existsSync(path)) {
      const removed = await git(repoPath, ["worktree", "remove", "--force", path]);
      if (removed.code !== 0) await rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
    await git(repoPath, ["worktree", "prune"]);
    await removeEntry(path);
    // An empty repo-slug parent directory is harmless; remove when empty.
    const parent = join(path, "..");
    await readdir(parent).then(async (entries) => {
      if (entries.length === 0) await rm(parent, { recursive: true, force: true }).catch(() => undefined);
    }).catch(() => undefined);
    return { removed: !existsSync(path) };
  });
}

/** Remove clean worktrees whose PR is closed/merged or no longer listed. Dirty worktrees are kept. */
export async function cleanupWorktrees(openKeys: Set<string>): Promise<{ removed: string[]; kept: string[] }> {
  const entries = await readIndex();
  const removed: string[] = [];
  const kept: string[] = [];
  for (const entry of entries) {
    if (openKeys.has(worktreeKey(entry.repoPath, entry.number))) continue;
    const status = await probeStatus(entry.repoPath, entry.path);
    if (status.state === "local-changes") {
      kept.push(entry.path);
      continue;
    }
    await discardWorktree(entry.repoPath, entry.number);
    removed.push(entry.path);
  }
  return { removed, kept };
}

export async function pushWorktree(
  worktreePath: string,
  target: string,
  headRefName: string,
): Promise<{ ok: boolean; sha?: string; error?: string }> {
  const head = await git(worktreePath, ["rev-parse", "HEAD"]);
  const sha = head.code === 0 ? head.stdout.trim() : undefined;
  // Never --force: if the remote moved, git rejects and we surface it instead of overwriting.
  const pushed = await git(worktreePath, ["push", target, `HEAD:${headRefName}`]);
  if (pushed.code !== 0) {
    const message = (pushed.stderr || pushed.stdout).trim().slice(0, 400);
    return { ok: false, error: `Push rejected (no force-push). The remote may have moved — pull in the latest head and try again. ${message}` };
  }
  return { ok: true, ...(sha === undefined ? {} : { sha }) };
}
