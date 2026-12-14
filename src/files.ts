import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";

const MAX_FILE_BYTES = 512 * 1024;
const HIDDEN = new Set(["node_modules", ".git"]);

export interface FileEntry {
  name: string;
  path: string;
  type: "file" | "dir";
}

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

/** Resolve symlinks along `path`, tolerating a missing leaf by resolving its nearest existing ancestor. */
async function realTarget(path: string): Promise<string> {
  let current = path;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch (error) {
      if (!isMissing(error)) throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      tail.push(basename(current));
      current = parent;
    }
  }
}

/** Resolve `rel` under `root`; throws if it escapes the project directory (including via symlinks). */
export async function resolveInside(root: string, rel: string): Promise<string> {
  const base = await realpath(resolve(root));
  const clean = rel.trim() === "" ? "." : rel;
  const candidate = resolve(base, clean);
  if (candidate !== base && !candidate.startsWith(base + sep)) {
    throw badRequest("Path escapes project root.");
  }
  const real = await realTarget(candidate);
  if (real !== base && !real.startsWith(base + sep)) {
    throw badRequest("Path escapes project root.");
  }
  return real;
}

export async function listFiles(root: string, rel = ""): Promise<FileEntry[]> {
  const dir = await resolveInside(root, rel);
  const entries = await readdir(dir, { withFileTypes: true });
  const list: FileEntry[] = [];
  for (const entry of entries) {
    if (HIDDEN.has(entry.name)) continue;
    list.push({
      name: entry.name,
      path: rel === "" ? entry.name : `${rel}/${entry.name}`,
      type: entry.isDirectory() ? "dir" : "file",
    });
  }
  list.sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1,
  );
  return list;
}

export async function readTextFile(
  root: string,
  rel: string,
): Promise<{ content: string; truncated: boolean; binary: boolean }> {
  const file = await resolveInside(root, rel);
  const info = await stat(file);
  if (!info.isFile()) throw badRequest("Not a file.");
  const buffer = await readFile(file);
  const truncated = buffer.length > MAX_FILE_BYTES;
  const slice = truncated ? buffer.subarray(0, MAX_FILE_BYTES) : buffer;
  const binary = slice.includes(0);
  return {
    content: binary ? "" : slice.toString("utf8"),
    truncated,
    binary,
  };
}

export async function writeTextFile(root: string, rel: string, content: string): Promise<void> {
  const file = await resolveInside(root, rel);
  const existing = await stat(file).catch(() => undefined);
  if (existing !== undefined && existing.size > MAX_FILE_BYTES) {
    throw badRequest("File is too large to edit.");
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}
