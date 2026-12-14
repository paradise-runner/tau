import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

process.env["TAU_DATA_DIR"] = await mkdtemp(join(tmpdir(), "tau-projects-data-"));
const { addProject, listProjects, removeProject } = await import("./projects.ts");

test("add project is idempotent and validates directory", async () => {
  const folder = await mkdtemp(join(tmpdir(), "tau-project-"));
  const project = await addProject(folder);
  assert.equal(project.path, resolve(folder));
  assert.equal((await addProject(folder)).id, project.id);
  assert.equal((await listProjects()).length, 1);
  await assert.rejects(() => addProject(join(folder, "missing")), /Not a directory/);
  await assert.rejects(() => addProject("   "), /required/);
  assert.equal(await removeProject(project.id), true);
  assert.equal(await removeProject(project.id), false);
  assert.equal((await listProjects()).length, 0);
});
