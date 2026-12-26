import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { run } from "./exec.ts";
import { cleanupWorktrees, discardWorktree, ensureWorktree, getWorktreeStatus, pushWorktree, worktreePathFor } from "./worktrees.ts";

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await run("git", ["-C", cwd, ...args], {
    env: { GIT_AUTHOR_NAME: "Tau Test", GIT_AUTHOR_EMAIL: "tau@example.test", GIT_COMMITTER_NAME: "Tau Test", GIT_COMMITTER_EMAIL: "tau@example.test" },
  });
  assert.equal(result.code, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("worktree per PR: fetch, reuse, protect local changes, discard, cleanup, push", async () => {
  process.env["TAU_DATA_DIR"] = mkdtempSync(join(tmpdir(), "tau-wt-"));
  const base = mkdtempSync(join(tmpdir(), "tau-wt-repos-"));
  const bare = join(base, "origin.git");
  const repo = join(base, "repo");
  await mkdir(bare);
  await git(bare, ["init", "--bare", "-b", "main"]);
  await git(base, ["clone", bare, repo]);
  await writeFile(join(repo, "app.txt"), "base\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base"]);
  await git(repo, ["push", "-u", "origin", "main"]);
  // Publish a PR-like head ref on the remote (what forge fetch refs point at).
  await git(repo, ["checkout", "-b", "feature"]);
  await writeFile(join(repo, "app.txt"), "pr change\n");
  await git(repo, ["commit", "-am", "pr change"]);
  const prSha = await git(repo, ["rev-parse", "HEAD"]);
  await git(repo, ["push", "origin", "HEAD:refs/pull/1/head"]);
  await git(repo, ["push", "origin", "HEAD:refs/heads/feature"]);
  await git(repo, ["checkout", "main"]);

  const path = worktreePathFor(repo, 1);
  const first = await ensureWorktree({ repoPath: repo, number: 1, fetchRef: "refs/pull/1/head", baseRefName: "main" });
  assert.equal(first.headSha, prSha);
  assert.equal(first.status.state, "clean");
  assert.equal(first.status.path, path);
  assert.equal(await readFile(join(path, "app.txt"), "utf8"), "pr change\n");

  // Clean reuse stays clean.
  const second = await ensureWorktree({ repoPath: repo, number: 1, fetchRef: "refs/pull/1/head", baseRefName: "main" });
  assert.equal(second.status.state, "clean");

  // Local edits are never discarded by ensureWorktree / cleanup.
  await writeFile(join(path, "app.txt"), "local edit\n");
  const dirty = await ensureWorktree({ repoPath: repo, number: 1, fetchRef: "refs/pull/1/head", baseRefName: "main" });
  assert.equal(dirty.status.state, "local-changes");
  assert.equal(await readFile(join(path, "app.txt"), "utf8"), "local edit\n");
  const cleanupDirty = await cleanupWorktrees(new Set());
  assert.deepEqual(cleanupDirty.removed, []);
  assert.equal(cleanupDirty.kept.length, 1);

  // Commit in the worktree and push through the same tool the agent uses.
  await git(path, ["commit", "-am", "address feedback"]);
  const pushed = await pushWorktree(path, "origin", "feature");
  assert.equal(pushed.ok, true);
  assert.ok(pushed.sha);
  const remoteHead = await git(bare, ["rev-parse", "refs/heads/feature"]);
  assert.equal(remoteHead, pushed.sha);

  // Non-fast-forward: remote advances, push must be rejected without force.
  await git(repo, ["checkout", "feature"]);
  await git(repo, ["fetch", "origin"]);
  await git(repo, ["reset", "--hard", "origin/feature"]);
  await writeFile(join(repo, "app.txt"), "remote moved\n");
  await git(repo, ["commit", "-am", "remote moved"]);
  await git(repo, ["push", "origin", "feature"]);
  await writeFile(join(path, "extra.txt"), "local\n");
  await git(path, ["add", "."]);
  await git(path, ["commit", "-m", "local commit"]);
  const rejected = await pushWorktree(path, "origin", "feature");
  assert.equal(rejected.ok, false);
  assert.match(rejected.error ?? "", /no force-push/i);

  // Discard removes it; status reports missing afterwards.
  const discarded = await discardWorktree(repo, 1);
  assert.equal(discarded.removed, true);
  const status = await getWorktreeStatus(repo, 1);
  assert.equal(status.state, "missing");

  // cleanupWorktrees removes clean worktrees for PRs no longer open.
  await ensureWorktree({ repoPath: repo, number: 1, fetchRef: "refs/pull/1/head", baseRefName: "main" });
  const cleanupClosed = await cleanupWorktrees(new Set());
  assert.equal(cleanupClosed.removed.length, 1);
});
