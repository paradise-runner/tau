import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listFiles, readTextFile, resolveInside, writeTextFile } from "./files.ts";

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "tau-files-"));
}

test("resolveInside rejects traversal", async () => {
  const root = await tempRoot();
  const real = await realpath(root);
  assert.equal(await resolveInside(root, "a.txt"), join(real, "a.txt"));
  assert.equal(await resolveInside(root, ""), real);
  await assert.rejects(() => resolveInside(root, "../outside.txt"), /escapes/);
  await assert.rejects(() => resolveInside(root, "/etc/passwd"), /escapes/);
  await assert.rejects(() => resolveInside(root, "a/../../outside.txt"), /escapes/);
});

test("resolveInside rejects symlink escapes", async () => {
  const root = await tempRoot();
  const outside = await tempRoot();
  await writeFile(join(outside, "secret.txt"), "secret");
  await symlink(outside, join(root, "link"));
  await assert.rejects(() => resolveInside(root, "link/secret.txt"), /escapes/);
  await assert.rejects(() => resolveInside(root, "link/new-file.txt"), /escapes/);
  await assert.rejects(() => readTextFile(root, "link/secret.txt"), /escapes/);
  await assert.rejects(() => writeTextFile(root, "link/secret.txt", "x"), /escapes/);
});

test("list, write, and read files", async () => {
  const root = await tempRoot();
  await writeFile(join(root, "b.txt"), "hello");
  await mkdir(join(root, "sub"));
  await writeFile(join(root, "sub", "a.txt"), "nested");
  await mkdir(join(root, "node_modules"));
  await writeFile(join(root, "node_modules", "skip.js"), "x");

  const entries = await listFiles(root);
  assert.deepEqual(
    entries.map((entry) => `${entry.type}:${entry.path}`),
    ["dir:sub", "file:b.txt"],
  );
  assert.deepEqual(
    (await listFiles(root, "sub")).map((entry) => entry.path),
    ["sub/a.txt"],
  );

  assert.equal((await readTextFile(root, "sub/a.txt")).content, "nested");
  await writeTextFile(root, "sub/new.txt", "created");
  assert.equal((await readTextFile(root, "sub/new.txt")).content, "created");
  await assert.rejects(() => readTextFile(root, "missing.txt"));
});

test("truncated files cannot be overwritten", async () => {
  const root = await tempRoot();
  const big = "x".repeat(600 * 1024);
  await writeFile(join(root, "big.txt"), big);
  const read = await readTextFile(root, "big.txt");
  assert.equal(read.truncated, true);
  await assert.rejects(() => writeTextFile(root, "big.txt", read.content), /too large/);
});
