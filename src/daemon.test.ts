import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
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
