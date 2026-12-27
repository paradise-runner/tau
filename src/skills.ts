import { DefaultResourceLoader, getAgentDir, SettingsManager, type ResourceDiagnostic, type Skill } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";

export interface SkillView {
  name: string;
  description: string;
  filePath: string;
  path: string;
  scope: "user" | "project" | "package";
  source: string;
  manualOnly: boolean;
}

export interface SkillDiagnostic {
  type: string;
  message: string;
  path: string;
}

export interface SkillsView {
  skills: SkillView[];
  diagnostics: SkillDiagnostic[];
}

function displayPath(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

function toView(skill: Skill): SkillView {
  const scope: SkillView["scope"] =
    skill.sourceInfo.origin === "package" ? "package" : skill.sourceInfo.scope === "project" ? "project" : "user";
  return {
    name: skill.name,
    description: skill.description,
    filePath: skill.filePath,
    path: displayPath(skill.filePath),
    scope,
    source: skill.sourceInfo.source,
    manualOnly: skill.disableModelInvocation,
  };
}

function toDiagnostic(diagnostic: ResourceDiagnostic): SkillDiagnostic {
  return { type: diagnostic.type, message: diagnostic.message, path: diagnostic.path === undefined ? "" : displayPath(diagnostic.path) };
}

export function dedupeSkills(views: SkillsView[]): SkillsView {
  const byPath = new Map<string, SkillView>();
  const diagnostics: SkillDiagnostic[] = [];
  const seenDiagnostics = new Set<string>();
  for (const view of views) {
    for (const skill of view.skills) {
      if (!byPath.has(skill.filePath)) byPath.set(skill.filePath, skill);
    }
    for (const diagnostic of view.diagnostics) {
      const key = `${diagnostic.type}\n${diagnostic.message}\n${diagnostic.path}`;
      if (seenDiagnostics.has(key)) continue;
      seenDiagnostics.add(key);
      diagnostics.push(diagnostic);
    }
  }
  return {
    skills: [...byPath.values()].sort((a, b) => a.name.localeCompare(b.name)),
    diagnostics,
  };
}

export async function discoverSkills(cwd: string, agentDir = getAgentDir()): Promise<SkillsView> {
  const settingsManager = SettingsManager.create(cwd, agentDir);
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();
  const { skills, diagnostics } = loader.getSkills();
  return {
    skills: skills.map(toView).sort((a, b) => a.name.localeCompare(b.name)),
    diagnostics: diagnostics.map(toDiagnostic),
  };
}

export async function filteredSessionResources(
  cwd: string,
  disabled: string[],
  agentDir = getAgentDir(),
): Promise<{ settingsManager: SettingsManager; resourceLoader: DefaultResourceLoader }> {
  const settingsManager = SettingsManager.create(cwd, agentDir);
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    skillsOverride: (base) => ({
      ...base,
      skills: base.skills.filter((skill) => !disabled.includes(skill.name)),
    }),
  });
  await resourceLoader.reload();
  return { settingsManager, resourceLoader };
}
