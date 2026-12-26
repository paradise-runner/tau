import assert from "node:assert/strict";
import test from "node:test";
import { latestByOthers, parseRemote, redactRemote, summarizeDetail } from "./forges.ts";

test("parseRemote handles ssh, https with credentials, and local paths", () => {
  assert.deepEqual(parseRemote("git@github.com:jo/tau.git"), {
    host: "github.com", owner: "jo", repo: "tau", scheme: "https", local: false,
  });
  assert.deepEqual(parseRemote("https://user:secret@github.com/jo/tau.git"), {
    host: "github.com", owner: "jo", repo: "tau", scheme: "https", local: false,
  });
  assert.deepEqual(parseRemote("http://192.168.1.88:3000/edwardch/lattice.git"), {
    host: "192.168.1.88:3000", owner: "edwardch", repo: "lattice", scheme: "http", local: false,
  });
  // Nested GitLab groups keep the full owner path.
  assert.deepEqual(parseRemote("git@gitlab.com:group/sub/project.git"), {
    host: "gitlab.com", owner: "group/sub", repo: "project", scheme: "https", local: false,
  });
  assert.equal(parseRemote("/Users/jo/git/tau")?.local, true);
  assert.equal(parseRemote("../relative")?.local, true);
});

test("redactRemote strips embedded credentials", () => {
  assert.equal(redactRemote("http://user:token@192.168.1.88:3000/o/r.git"), "http://192.168.1.88:3000/o/r.git");
  assert.equal(redactRemote("git@github.com:o/r.git"), "git@github.com:o/r.git");
});

test("latestByOthers ignores the viewer's own comments", () => {
  const comments = [
    { id: "1", author: "me", body: "mine", createdAt: 500, kind: "comment" as const },
    { id: "2", author: "dana", body: "theirs", createdAt: 300, kind: "comment" as const },
    { id: "3", author: "sam", body: "older", createdAt: 100, kind: "comment" as const },
  ];
  assert.equal(latestByOthers(comments, "me"), 300);
  assert.equal(latestByOthers(comments), 500);
  assert.equal(latestByOthers([], "me"), undefined);
  const detail = summarizeDetail([], comments);
  assert.equal(detail.commentsCount, 3);
  assert.equal(detail.latestCommentAt, 500);
});
