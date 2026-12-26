import assert from "node:assert/strict";
import test from "node:test";
import { isRunActive, isUnread, runDisplay } from "./runState.ts";

test("isRunActive covers streaming and unsettled states", () => {
  assert.equal(isRunActive(undefined), false);
  assert.equal(isRunActive({ isStreaming: true }), true);
  assert.equal(isRunActive({ state: "preparing" }), true);
  assert.equal(isRunActive({ state: "running" }), true);
  assert.equal(isRunActive({ state: "waiting" }), true);
  assert.equal(isRunActive({ state: "done" }), false);
  assert.equal(isRunActive({ status: "error" }), false);
});

test("isUnread compares finishedAt with readAt", () => {
  assert.equal(isUnread(undefined), false);
  assert.equal(isUnread({}), false);
  assert.equal(isUnread({ finishedAt: 10 }), true);
  assert.equal(isUnread({ finishedAt: 10, readAt: 10 }), false);
  assert.equal(isUnread({ finishedAt: 10, readAt: 11 }), false);
});

test("runDisplay classifies sessions and review runs", () => {
  assert.equal(runDisplay({}), "idle");
  assert.equal(runDisplay({ isStreaming: true }), "working");
  assert.equal(runDisplay({ state: "preparing" }), "working");
  assert.equal(runDisplay({ state: "running" }), "working");
  assert.equal(runDisplay({ state: "waiting" }), "waiting");
  assert.equal(runDisplay({ state: "error", finishedAt: 1 }), "error");
  assert.equal(runDisplay({ status: "stopped", finishedAt: 1 }), "stopped");
  assert.equal(runDisplay({ status: "done", finishedAt: 10 }), "unread");
  assert.equal(runDisplay({ status: "done", finishedAt: 10, readAt: 10 }), "done");
});
