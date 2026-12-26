import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Seed a temp data dir with one running review run before loading the module.
const dataDir = mkdtempSync(join(tmpdir(), "tau-review-runs-"));
process.env["TAU_DATA_DIR"] = dataDir;
process.env["TAU_DAEMON_PORT"] = "9";
mkdirSync(join(dataDir, "data"), { recursive: true });
const repoPath = "/tmp/example-repo";
const seedRun = {
  id: "r1",
  repoPath,
  number: 7,
  role: "review" as const,
  headSha: "aaaaaaa",
  baseRefName: "main",
  state: "running" as const,
  sessionId: "s1",
  startedAt: Date.now() - 5000,
};
writeFileSync(
  join(dataDir, "data", "reviews.json"),
  JSON.stringify({
    config: { roots: ["~/git"], tokens: {}, types: {} },
    watermarks: {},
    plans: {},
    sent: {},
    runs: { [`${repoPath}#7`]: [seedRun] },
  }),
);

const { markReviewSettled, reviewView, submitPlan, submitReviewResult } = await import("./reviews.ts");

test("reviewView computes unread and stale flags", () => {
  const finished = { ...seedRun, state: "done" as const, finishedAt: 1000, headSha: "old111" };
  assert.deepEqual(
    { unread: reviewView(finished, "new222").unread, stale: reviewView(finished, "new222").stale },
    { unread: true, stale: true },
  );
  assert.equal(reviewView({ ...finished, readAt: 2000 }, "new222").unread, false);
  assert.equal(reviewView(finished, "old111").stale, false);
  assert.deepEqual(
    { unread: reviewView(seedRun, "aaaaaaa").unread, stale: reviewView(seedRun, "aaaaaaa").stale },
    { unread: false, stale: false },
  );
  assert.equal(reviewView({ ...finished, state: "error" }, "new222").stale, false);
  assert.equal(reviewView({ ...finished, state: "error" }, "new222").unread, true);
});

test("submitReviewResult stores structured findings locally; settle marks done and captures state", async () => {
  const result = await submitReviewResult(repoPath, 7, "s1", "Two issues worth fixing.", [
    { title: "Race in save()", severity: "Major", file: "src/daemon.ts", line: 142, body: "Chain promises." },
    { title: "", summary: "ignored" },
    { title: "Rename helper", severity: "", body: "Clarity." },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.review.summary, "Two issues worth fixing.");
  assert.equal(result.review.findings?.length, 2);
  assert.equal(result.review.findings?.[0]?.severity, "major");
  assert.equal(result.review.findings?.[0]?.file, "src/daemon.ts");
  assert.equal(result.review.findings?.[1]?.severity, "note");

  await markReviewSettled({ repoPath, number: 7, sessionId: "s1", status: "done", finishedAt: 5000 });
  // Second run keeps history and settles independently.
  const second = await submitReviewResult(repoPath, 7, "s1", "Updated summary", [{ title: "One issue", severity: "blocker" }]);
  assert.equal(second.review.findings?.length, 1);
  assert.equal(second.review.findings?.[0]?.severity, "blocker");
});

test("submitPlan records the completed review run the plan was generated from", async () => {
  const plan = await submitPlan(repoPath, 7, "s1", [{ title: "Fix race", summary: "Chain saves", reply: "Fixed" }]);
  assert.equal(plan.reviewRunId, "r1");
  assert.equal(plan.sections.length, 1);
});
