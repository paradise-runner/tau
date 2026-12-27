import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { discoverSkills, filteredSessionResources } from "./skills.ts";

async function writeSkill(dir: string, name: string, description: string): Promise<void> {
  await mkdir(join(dir, name), { recursive: true });
  await writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\nBody\n`);
}

test("discovers user and project skills and filters disabled names for a session", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-skills-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  await writeSkill(join(agentDir, "skills"), "user-skill", "User level skill");
  await writeSkill(join(cwd, ".pi", "skills"), "project-skill", "Project level skill");
  await writeSkill(join(cwd, ".agents", "skills"), "agents-skill", "Agents folder skill");

  const discovered = await discoverSkills(cwd, agentDir);
  const byName = new Map(discovered.skills.map((skill) => [skill.name, skill]));
  assert.equal(byName.get("user-skill")?.scope, "user");
  assert.equal(byName.get("project-skill")?.scope, "project");
  assert.equal(byName.get("agents-skill")?.scope, "project");
  assert.match(byName.get("project-skill")?.path ?? "", /\.pi\/skills\/project-skill\/SKILL\.md$/);

  const filtered = await filteredSessionResources(cwd, ["project-skill"], agentDir);
  const names = filtered.resourceLoader.getSkills().skills.map((skill) => skill.name);
  assert.ok(names.includes("user-skill"));
  assert.ok(!names.includes("project-skill"));
});
