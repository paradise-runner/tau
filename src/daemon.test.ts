import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function startDaemon(dataDir: string, port: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, [join(import.meta.dirname, "daemon.ts")], {
    env: { ...process.env, TAU_DATA_DIR: dataDir, TAU_DAEMON_PORT: String(port) },
    stdio: "ignore",
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return child;
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill("SIGKILL");
  throw new Error("Daemon did not start.");
}

async function stopDaemon(child: ChildProcess): Promise<void> {
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

test("sessions and their files survive a daemon restart, and delete removes the transcript", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tau-daemon-"));
  const port = await freePort();
  let daemon = await startDaemon(dataDir, port);
  try {
    const created = (await (
      await fetch(`http://127.0.0.1:${port}/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "casual" }),
      })
    ).json()) as { id: string; file: string };
    assert.ok(created.id);
    // Pi writes its session file lazily on first entry; create it so the restart keeps the record.
    await writeFile(created.file, "");

    await stopDaemon(daemon);
    daemon = await startDaemon(dataDir, port);
    const list = (await (await fetch(`http://127.0.0.1:${port}/sessions`)).json()) as Array<{ id: string }>;
    assert.ok(list.some((session) => session.id === created.id));

    const badQueue = await fetch(`http://127.0.0.1:${port}/sessions/${encodeURIComponent(created.id)}/queue/remove`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(badQueue.status, 400);
    const emptyQueue = (await (
      await fetch(`http://127.0.0.1:${port}/sessions/${encodeURIComponent(created.id)}/queue/remove`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "followUp", index: 0 }),
      })
    ).json()) as { ok: boolean; steering: string[]; followUp: string[] };
    assert.deepEqual(emptyQueue, { ok: true, steering: [], followUp: [] });

    await fetch(`http://127.0.0.1:${port}/sessions/${encodeURIComponent(created.id)}`, { method: "DELETE" });
    assert.equal(existsSync(created.file), false);
  } finally {
    if (daemon.exitCode === null) await stopDaemon(daemon);
  }
});

test("sessions archive, restore, and auto-archive past the configured threshold", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tau-daemon-"));
  const port = await freePort();
  let daemon = await startDaemon(dataDir, port);
  try {
    const created = (await (
      await fetch(`http://127.0.0.1:${port}/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "casual" }),
      })
    ).json()) as { id: string; file: string };
    await writeFile(created.file, "");
    const sessionUrl = `http://127.0.0.1:${port}/sessions/${encodeURIComponent(created.id)}`;

    const archived = (await (
      await fetch(sessionUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ archived: true }),
      })
    ).json()) as { archivedAt?: number };
    assert.equal(typeof archived.archivedAt, "number");

    const restored = (await (
      await fetch(sessionUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ archived: false }),
      })
    ).json()) as { archivedAt?: number };
    assert.equal(restored.archivedAt, undefined);

    const read = await fetch(sessionUrl, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ read: true }),
    });
    assert.equal(read.status, 200);
    const badPatch = await fetch(sessionUrl, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(badPatch.status, 400);

    await stopDaemon(daemon);
    const sessionsPath = join(dataDir, "data", "sessions.json");
    const stored = JSON.parse(await readFile(sessionsPath, "utf8")) as Array<Record<string, unknown>>;
    stored[0]!["updatedAt"] = Date.now() - 31 * 86_400_000;
    await writeFile(sessionsPath, JSON.stringify(stored));
    await writeFile(join(dataDir, "data", "settings.json"), JSON.stringify({ autoArchiveDays: 30 }));
    daemon = await startDaemon(dataDir, port);

    const swept = (await (await fetch(`http://127.0.0.1:${port}/sessions`)).json()) as Array<{ id: string; archivedAt?: number }>;
    assert.equal(typeof swept.find((session) => session.id === created.id)?.archivedAt, "number");

    const afterSweep = (await (
      await fetch(sessionUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ archived: false }),
      })
    ).json()) as { archivedAt?: number };
    assert.equal(afterSweep.archivedAt, undefined);
  } finally {
    if (daemon.exitCode === null) await stopDaemon(daemon);
  }
});

test("messages cost includes all usage entries and flags catalog estimates", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tau-daemon-"));
  const port = await freePort();
  let daemon = await startDaemon(dataDir, port);
  try {
    const create = async () =>
      (await (
        await fetch(`http://127.0.0.1:${port}/sessions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "casual" }),
        })
      ).json()) as { id: string; file: string; cwd: string };
    const estimated = await create();
    const reported = await create();
    await stopDaemon(daemon);
    const usage = (total: number, totalFromProvider: boolean) => ({
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total, totalFromProvider },
    });
    const sessionFile = (record: { id: string; cwd: string }, entries: unknown[]) =>
      [
        JSON.stringify({ type: "session", version: 3, id: record.id, timestamp: "2026-01-01T00:00:00.000Z", cwd: record.cwd }),
        ...entries.map((entry, index) =>
          JSON.stringify({ ...(entry as Record<string, unknown>), id: `e${index}`, parentId: index === 0 ? null : `e${index - 1}`, timestamp: "2026-01-01T00:00:00.000Z" }),
        ),
      ].join("\n") + "\n";
    const assistant = (total: number, totalFromProvider: boolean) => ({
      type: "message",
      message: {
        role: "assistant",
        content: [],
        api: "openai-completions",
        provider: "deepseek",
        model: "deepseek-flash",
        usage: usage(total, totalFromProvider),
        stopReason: "stop",
        timestamp: 1,
      },
    });
    await writeFile(
      estimated.file,
      sessionFile(estimated, [
        assistant(0.3, false),
        { type: "usage", kind: "cache_warm", provider: "deepseek", model: "deepseek-flash", usage: usage(0.4, true) },
      ]),
    );
    await writeFile(reported.file, sessionFile(reported, [assistant(0.5, true)]));
    daemon = await startDaemon(dataDir, port);

    const estimateBody = (await (
      await fetch(`http://127.0.0.1:${port}/sessions/${encodeURIComponent(estimated.id)}/messages`)
    ).json()) as { cost: number; costEstimated: boolean };
    assert.equal(estimateBody.cost, 0.7);
    assert.equal(estimateBody.costEstimated, true);

    const reportedBody = (await (
      await fetch(`http://127.0.0.1:${port}/sessions/${encodeURIComponent(reported.id)}/messages`)
    ).json()) as { cost: number; costEstimated: boolean };
    assert.equal(reportedBody.cost, 0.5);
    assert.equal(reportedBody.costEstimated, false);
  } finally {
    if (daemon.exitCode === null) await stopDaemon(daemon);
  }
});

test("review sessions keep their PR metadata across restart and validate creation", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tau-daemon-review-"));
  const worktree = mkdtempSync(join(tmpdir(), "tau-daemon-review-wt-"));
  const port = await freePort();
  let daemon = await startDaemon(dataDir, port);
  try {
    const base = `http://127.0.0.1:${port}`;
    const missing = await fetch(`${base}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "review", cwd: worktree }),
    });
    assert.equal(missing.status, 400);

    const review = { repoPath: "/tmp/repo", number: 12, role: "plan", repoDisplay: "o/r", worktreePath: worktree, url: "https://example.test/pull/12" };
    const created = (await (
      await fetch(`${base}/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "review", cwd: worktree, review, title: "Plan — o/r#12" }),
      })
    ).json()) as { id: string; kind: string; review: typeof review; title: string; file: string };
    assert.equal(created.kind, "review");
    assert.deepEqual(created.review, review);
    assert.equal(created.title, "Plan — o/r#12");
    await writeFile(created.file, "");

    await stopDaemon(daemon);
    daemon = await startDaemon(dataDir, port);
    const list = (await (await fetch(`${base}/sessions`)).json()) as Array<{ id: string; kind: string; review?: typeof review }>;
    const persisted = list.find((session) => session.id === created.id);
    assert.equal(persisted?.kind, "review");
    assert.deepEqual(persisted?.review, review);
  } finally {
    if (daemon.exitCode === null) await stopDaemon(daemon);
  }
});
