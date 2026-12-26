import { homedir } from "node:os";
import { join } from "node:path";

export function tauDir(): string {
  return process.env["TAU_DATA_DIR"] ?? join(homedir(), ".tau");
}

export function dataDir(): string {
  return join(tauDir(), "data");
}

export function casualDir(): string {
  return join(tauDir(), "casual");
}

export function piSessionDir(): string {
  return join(tauDir(), "pi-sessions");
}

export function projectsFile(): string {
  return join(dataDir(), "projects.json");
}

export function sessionsFile(): string {
  return join(dataDir(), "sessions.json");
}

export function settingsFile(): string {
  return join(dataDir(), "settings.json");
}

export function reviewsFile(): string {
  return join(dataDir(), "reviews.json");
}

export function worktreesDir(): string {
  return join(tauDir(), "worktrees");
}

export function worktreesIndexFile(): string {
  return join(dataDir(), "worktrees.json");
}
