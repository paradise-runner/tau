export function isSvgPath(path: string): boolean {
  return path.trim().toLowerCase().endsWith(".svg");
}

/** Return a project-relative .svg path, or null if it is not an in-project SVG. */
export function normalizeSvgPath(path: string, projectPath?: string): string | null {
  let clean = path.trim().replace(/^["'`]|["'`]$/g, "").replace(/^file:\/\//, "");
  if (!isSvgPath(clean)) return null;
  if (projectPath !== undefined) {
    const base = projectPath.replace(/\/+$/, "");
    if (clean.startsWith(`${base}/`)) clean = clean.slice(base.length + 1);
  }
  clean = clean.replace(/^\.\//, "");
  if (
    clean === "" ||
    clean.includes("://") ||
    clean.startsWith("/") ||
    clean.startsWith("~") ||
    clean.split("/").includes("..")
  ) {
    return null;
  }
  return clean;
}

/** Pull an SVG path out of write/edit-style tool args. Shell commands are ignored. */
export function svgPathFromToolArgs(args: unknown, projectPath?: string): string | null {
  if (args === null || typeof args !== "object") return null;
  const record = args as Record<string, unknown>;
  for (const key of ["path", "file_path", "filePath"]) {
    const value = record[key];
    if (typeof value === "string") {
      const result = normalizeSvgPath(value, projectPath);
      if (result !== null) return result;
    }
  }
  return null;
}
