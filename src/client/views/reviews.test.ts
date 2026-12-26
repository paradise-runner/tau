import assert from "node:assert/strict";
import test from "node:test";
import type { PrDetail, ReviewPr, ReviewRunView } from "../state.ts";
import { hasFeedbackToAddress, prNeedsAttention } from "./reviews.ts";

const pr = { author: "jo", authorIsMe: true, reviewDecision: "review_required" } as unknown as ReviewPr;

function detail(overrides: { threads?: PrDetail["threads"]; comments?: PrDetail["detail"]["comments"]; review?: ReviewRunView } = {}) {
  return {
    threads: overrides.threads ?? [],
    detail: { threads: overrides.threads ?? [], comments: overrides.comments ?? [], commentsCount: 0 },
    review: overrides.review,
  };
}

const thread = (resolved: boolean, author = "rev", authors?: string[]) => ({ id: "t", author, body: "x", createdAt: 1, resolved, ...(authors === undefined ? {} : { authors }) });
const comment = (author: string, kind: "comment" | "review" | "review-comment" = "comment") => ({ id: "c", author, body: "x", createdAt: 1, kind });

test("no feedback on a clean own PR", () => {
  assert.equal(hasFeedbackToAddress(pr, detail()), false);
});

test("unresolved thread, external comment, requested changes, or review findings count as feedback", () => {
  assert.equal(hasFeedbackToAddress(pr, detail({ threads: [thread(false)] })), true);
  assert.equal(hasFeedbackToAddress(pr, detail({ comments: [comment("rev")] })), true);
  assert.equal(hasFeedbackToAddress(pr, detail({ comments: [comment("rev", "review")] })), true);
  assert.equal(hasFeedbackToAddress({ ...pr, reviewDecision: "changes_requested" }, detail()), true);
  const review = { state: "done", findings: [{ title: "bug", severity: "major" }] } as unknown as ReviewRunView;
  assert.equal(hasFeedbackToAddress(pr, detail({ review })), true);
});

test("bot authored threads and comments do not count as feedback", () => {
  assert.equal(hasFeedbackToAddress(pr, detail({ threads: [thread(false, "copilot-pull-request-reviewer")] })), false);
  assert.equal(hasFeedbackToAddress(pr, detail({ threads: [thread(false, "dependabot[bot]")] })), false);
  assert.equal(hasFeedbackToAddress(pr, detail({ comments: [comment("copilot-pull-request-reviewer", "review")] })), false);
  assert.equal(hasFeedbackToAddress(pr, detail({ threads: [thread(false, "jo", ["jo", "copilot-pull-request-reviewer"])] })), false);
});

test("own comments, own threads, resolved threads and inline comments do not count", () => {
  assert.equal(hasFeedbackToAddress(pr, detail({ threads: [thread(true)] })), false);
  assert.equal(hasFeedbackToAddress(pr, detail({ threads: [thread(false, "jo", ["jo"])] })), false);
  assert.equal(hasFeedbackToAddress(pr, detail({ threads: [thread(false, "jo", ["jo", "rev"])] })), true);
  assert.equal(hasFeedbackToAddress(pr, detail({ comments: [comment("jo")] })), false);
  assert.equal(hasFeedbackToAddress(pr, detail({ comments: [comment("rev", "review-comment")] })), false);
});

test("prNeedsAttention combines unseen flags and the unread review run", () => {
  const quiet = { ...pr, unseenCommits: false, unseenComments: false } as ReviewPr;
  assert.equal(prNeedsAttention(quiet), false);
  assert.equal(prNeedsAttention({ ...quiet, unseenCommits: true }), true);
  assert.equal(prNeedsAttention({ ...quiet, unseenComments: true }), true);
  assert.equal(prNeedsAttention({ ...quiet, review: { finishedAt: 10 } as ReviewRunView }), true);
  assert.equal(prNeedsAttention({ ...quiet, review: { finishedAt: 10, readAt: 10 } as ReviewRunView }), false);
});
