import DOMPurify from "dompurify";
import { marked } from "marked";
import type { Block } from "./state.ts";

marked.setOptions({ gfm: true, breaks: true });

export function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(marked.parse(text, { async: false }) as string)
    .replace(/<table>/g, '<div class="md-table"><table>')
    .replace(/<\/table>/g, "</table></div>");
}

export type Theme = "system" | "light" | "dark";

export const THEME_COLORS = [
  { id: "clay", name: "Clay", light: "#a34b25", dark: "#e08a5f" },
  { id: "ink", name: "Ink", light: "#3c3a36", dark: "#c9c2b6" },
  { id: "olive", name: "Olive", light: "#5b6b2f", dark: "#a8bd6a" },
  { id: "ocean", name: "Ocean", light: "#2f6b8f", dark: "#6fb3d9" },
  { id: "plum", name: "Plum", light: "#7a4368", dark: "#c98bb4" },
] as const;

export type ThemeColor = (typeof THEME_COLORS)[number]["id"];

export function getTheme(): Theme {
  const value = localStorage.getItem("tau.theme");
  return value === "light" || value === "dark" ? value : "system";
}

export function getThemeColor(): ThemeColor {
  const value = localStorage.getItem("tau.themeColor");
  return THEME_COLORS.some((color) => color.id === value) ? (value as ThemeColor) : "clay";
}

export function effectiveDark(): boolean {
  const theme = getTheme();
  return theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
}

export function applyTheme(): void {
  const theme = getTheme();
  if (theme === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", theme);
  const dark = effectiveDark();
  const meta = document.getElementById("theme-color");
  if (meta !== null) meta.setAttribute("content", dark ? "#161513" : "#e9e4dc");
  const color = THEME_COLORS.find((option) => option.id === getThemeColor())!;
  document.documentElement.style.setProperty("--accent", dark ? color.dark : color.light);
}

export function getSendKey(): "enter" | "meta" {
  return localStorage.getItem("tau.sendKey") === "meta" ? "meta" : "enter";
}

export function isTouch(): boolean {
  return matchMedia("(pointer: coarse)").matches;
}

export function getThinkingPref(): "hidden" | "collapsed" | "expanded" {
  const value = localStorage.getItem("tau.thinking");
  return value === "collapsed" || value === "expanded" ? value : "hidden";
}

export function getDefaultModel(): string {
  return localStorage.getItem("tau.defaultModel") ?? "";
}

export function getDefaultThinking(): string {
  return localStorage.getItem("tau.defaultThinking") ?? "";
}

export function getPathRoot(): string {
  return localStorage.getItem("tau.pathRoot") ?? "~";
}



export function favKey(model: { provider: string; id: string }): string {
  return `${model.provider}/${model.id}`;
}


export function getFavModels(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem("tau.favModels") ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export const ICONS: Record<string, string> = {
  chat: '<path d="M4 5h16v11H9l-5 4V5Z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3 11c.6.5 1 1.3 1 2h4c0-.7.4-1.5 1-2a6 6 0 0 0-3-11Z"/>',
  terminal: '<path d="m5 8 3 3-3 3M11 14h6"/>',
  file: '<path d="M7 3h7l5 5v13H7V3Z"/><path d="M14 3v5h5"/>',
  chevronLeft: '<path d="m15 5-7 7 7 7"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  check: '<path d="m5 12 4 4 10-9"/>',
  alert: '<path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v4M12 17v.01"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 4 2c-.9.7-1.5 1.2-1.5 2.2M12 17v.01"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  archive: '<rect x="4" y="4" width="16" height="5"/><path d="M6 9v10h12V9M10 13h4"/>',
  restore: '<path d="M4 12a8 8 0 1 0 2.3-5.7L4 8"/><path d="M4 4v4h4"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  image: '<rect x="4" y="4" width="16" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m4 17 5-4 4 3 3-2 4 4"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3Z"/>',
  review: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.3 2.3 4.7-5.2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
  skill: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/><path d="m18.5 16 .7 2.1 2.1.7-2.1.7-.7 2.1-.7-2.1-2.1-.7 2.1-.7.7-2.1Z"/>',
};

export function icon(name: string, cls = ""): string {
  return `<svg class="icon ${cls}" viewBox="0 0 24 24">${ICONS[name] ?? ""}</svg>`;
}

export function fmtTime(timestamp: number | undefined): string {
  if (timestamp === undefined) return "";
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function fmtCost(cost: number, estimated = false): string {
  if (!Number.isFinite(cost) || cost <= 0) return "$0.00";
  const value = cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`;
  return estimated ? `~${value}` : value;
}


export function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}


export function timeAgo(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function blocksText(blocks: Block[]): string {
  return blocks
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}
