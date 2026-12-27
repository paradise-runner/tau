import { randomUUID } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { projectsFile } from "./paths.ts";
import { readJson, writeJson } from "./store.ts";

export interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  disabledSkills?: string[];
}

export function expandHome(input: string): string {
  if (input === "~") return homedir();
  if (input.startsWith("~/")) return join(homedir(), input.slice(2));
  return input;
}

export async function listProjects(): Promise<Project[]> {
  return readJson<Project[]>(projectsFile(), []);
}

export async function getProject(id: string): Promise<Project | undefined> {
  return (await listProjects()).find((project) => project.id === id);
}

export async function addProject(input: string, options: { create?: boolean } = {}): Promise<Project> {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Path is required.");
  const path = resolve(expandHome(trimmed));
  const info = await stat(path).catch(() => undefined);
  if (info === undefined) {
    if (options.create !== true) {
      throw Object.assign(new Error(`Folder does not exist: ${path}`), { statusCode: 404 });
    }
    await mkdir(path, { recursive: true });
  } else if (!info.isDirectory()) {
    throw new Error(`Not a directory: ${path}`);
  }
  const projects = await listProjects();
  const existing = projects.find((project) => project.path === path);
  if (existing !== undefined) return existing;
  const project: Project = {
    id: randomUUID(),
    name: basename(path) || path,
    path,
    createdAt: Date.now(),
  };
  projects.push(project);
  await writeJson(projectsFile(), projects);
  return project;
}

export async function setProjectDisabledSkills(id: string, disabled: string[]): Promise<Project | undefined> {
  const projects = await listProjects();
  const project = projects.find((item) => item.id === id);
  if (project === undefined) return undefined;
  const next = [...new Set(disabled.map((name) => name.trim()).filter((name) => name !== ""))].sort();
  if (next.length === 0) delete project.disabledSkills;
  else project.disabledSkills = next;
  await writeJson(projectsFile(), projects);
  return project;
}

export async function removeProject(id: string): Promise<boolean> {
  const projects = await listProjects();
  const next = projects.filter((project) => project.id !== id);
  if (next.length === projects.length) return false;
  await writeJson(projectsFile(), next);
  return true;
}
