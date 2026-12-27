import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

process.env["TAU_DATA_DIR"] = await mkdtemp(join(tmpdir(), "tau-projects-data-"));
const { addProject, listProjects, removeProject, setProjectDisabledSkills } = await import("./projects.ts");

test("add project is idempotent and validates directory", async () => {
  const folder = await mkdtemp(join(tmpdir(), "tau-project-"));
  const project = await addProject(folder);
  assert.equal(project.path, resolve(folder));
  assert.equal((await addProject(folder)).id, project.id);
  assert.equal((await listProjects()).length, 1);
  const missing = join(folder, "missing");
  await assert.rejects(() => addProject(missing), /does not exist/);
  const created = await addProject(join(missing, "nested"), { create: true });
  assert.equal(created.path, resolve(missing, "nested"));
  const updated = await setProjectDisabledSkills(project.id, ["b", "a", "a", " "]);
  assert.deepEqual(updated?.disabledSkills, ["a", "b"]);
  assert.equal((await setProjectDisabledSkills(project.id, []))?.disabledSkills, undefined);
  assert.equal(await setProjectDisabledSkills("missing", ["a"]), undefined);
  const file = join(folder, "file");
  await writeFile(file, "");
  await assert.rejects(() => addProject(file, { create: true }), /Not a directory/);
  await assert.rejects(() => addProject("   "), /required/);
  assert.equal(await removeProject(project.id), true);
  assert.equal(await removeProject(project.id), false);
  assert.equal(await removeProject(created.id), true);
  assert.equal((await listProjects()).length, 0);
});
