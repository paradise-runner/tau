import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertExpectedHead, completePlanSections, pickMergeMethod, submitPlan, togglePlan, unseenFlags } from "./reviews.ts";

test("expected head guard and merge method selection", () => {
  assert.equal(assertExpectedHead("abc1234", "abc1234"), "abc1234");
  assert.throws(() => assertExpectedHead("", "abc1234"), /expectedHeadSha is required/);
  assert.throws(() => assertExpectedHead("old1111", "new2222"), (error: unknown) => {
    return error instanceof Error && /head changed/.test(error.message) && (error as { statusCode?: number }).statusCode === 409;
  });
  assert.equal(pickMergeMethod(["merge", "squash"], undefined), "merge");
  assert.equal(pickMergeMethod(["squash", "rebase"], undefined), "squash");
  assert.equal(pickMergeMethod(["merge", "squash"], "squash"), "squash");
  assert.throws(() => pickMergeMethod(["merge"], "rebase"), /not allowed/);
});

test("unseen flags compare watermarks and ignore never-seen PRs", () => {
  const pr = { headSha: "new", latestCommentAt: 200 };
  assert.deepEqual(unseenFlags(pr, undefined), { unseenCommits: false, unseenComments: false });
  assert.deepEqual(unseenFlags(pr, { seenHeadSha: "old", seenCommentAt: 100 }), { unseenCommits: true, unseenComments: true });
  assert.deepEqual(unseenFlags(pr, { seenHeadSha: "new", seenCommentAt: 200 }), { unseenCommits: false, unseenComments: false });
  assert.deepEqual(unseenFlags({ headSha: "new" }, { seenHeadSha: "new", seenCommentAt: 0 }), { unseenCommits: false, unseenComments: false });
});

test("plan: toggles, keeps applied sections, replaces pending sections on regenerate", async () => {
  process.env["TAU_DATA_DIR"] = mkdtempSync(join(tmpdir(), "tau-reviews-"));
  const repoPath = "/tmp/example-repo";
  const first = await submitPlan(repoPath, 7, "session-1", [
    { title: "Fix A", summary: "do A", files: ["a.ts"], threads: ["t1"], reply: "Fixed A" },
    { title: "Fix B", summary: "do B", threads: ["t2"], reply: "Fixed B" },
    { title: "", summary: "ignored (no title)" },
  ]);
  assert.equal(first.sections.length, 2);
  assert.deepEqual(first.sections.map((s) => s.id), ["s1", "s2"]);
  assert.ok(first.sections.every((s) => s.selected && s.status === "pending"));
  assert.equal(first.sessionId, "session-1");

  const toggled = await togglePlan(repoPath, 7, ["s2"]);
  assert.deepEqual(toggled.sections.map((s) => s.selected), [false, true]);

  const completed = await completePlanSections(repoPath, 7, [{ id: "s2", status: "applied", commit: "abc1234" }]);
  assert.equal(completed.sections.find((s) => s.id === "s2")?.status, "applied");
  assert.equal(completed.sections.find((s) => s.id === "s2")?.commit, "abc1234");

  const regenerated = await submitPlan(repoPath, 7, "session-1", [{ title: "Fix C", summary: "do C", reply: "Fixed C" }]);
  const statuses = regenerated.sections.map((s) => `${s.id}:${s.status}:${s.title}`);
  assert.ok(statuses.includes("s2:applied:Fix B"), statuses.join(","));
  const pendingTitles = regenerated.sections.filter((s) => s.status === "pending").map((s) => s.title);
  assert.deepEqual(pendingTitles, ["Fix C"]);
  // Applied section stays while unselected pending sections are gone.
  assert.equal(regenerated.sections.filter((s) => s.title === "Fix A").length, 0);
});
