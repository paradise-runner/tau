import type { ChatState, ClientBlock, ClientMessage, CommandInfo, ModelInfo, SessionInfo } from "../daemon.ts";
import type { FileEntry } from "../files.ts";
import type { Project } from "../projects.ts";
import type { SkillDiagnostic, SkillView } from "../skills.ts";
import type {
  Plan,
  PlanSection,
  PrDetailView,
  PrView,
  PublicReviewsConfig,
  ReviewFinding,
  ReviewRun,
  ReviewRunView,
  ReviewsSnapshot,
  ReviewSessionMeta,
  SentEntry,
  WorktreeView,
} from "../reviews.ts";

export type { ChatState, CommandInfo, ModelInfo, SessionInfo };
export type { ClientBlock as Block, ClientMessage as Message } from "../daemon.ts";
export type { FileEntry } from "../files.ts";
export type { ForgeSupport, ForgeStatus as ReviewForgeStatus, MergeMethod, PrComment as ReviewComment, PrThread as ReviewThread, RepoInfo as ReviewRepo } from "../forges.ts";
export type { Project } from "../projects.ts";
export type { SkillDiagnostic, SkillView } from "../skills.ts";
export type { Plan, PlanSection, ReviewFinding, ReviewRun, ReviewRunView, ReviewsSnapshot, ReviewSessionMeta, SentEntry, WorktreeView };
export type { PrDetailView as PrDetail, PrView as ReviewPr, PublicReviewsConfig as ReviewsConfig } from "../reviews.ts";
export type { RunState as ReviewRunState } from "../runState.ts";
export type { SessionStatus } from "../status.ts";
export type { WorktreeStatus } from "../worktrees.ts";
export type { AskOption, AskQuestion, AskRequest } from "../askUserTool.ts";

export interface MessagesResponse {
  messages: ClientMessage[];
  isStreaming: boolean;
  cost?: number;
  costEstimated?: boolean;
  context?: { tokens: number | null; percent: number | null; contextWindow: number } | null;
}

export type SettingsPage = "index" | "appearance" | "chat" | "models" | "projects" | "reviews" | "sessions";

export function readCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as T);
  } catch {
    return null;
  }
}

export function writeCache(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota or private mode: caching is best-effort.
  }
}

export const state = {
  tab: "casual" as "casual" | "reviews" | "projects",
  projects: [] as Project[],
  sessions: [] as SessionInfo[],
  openSessionId: null as string | null,
  messages: [] as ClientMessage[],
  streaming: false,
  sessionCost: 0,
  sessionCostEstimated: false,
  contextUsage: null as { tokens: number | null; percent: number | null; contextWindow: number } | null,
  live: { text: "", thinking: "", status: "", tool: "" },
  liveRate: null as number | null,
  liveChars: 0,
  liveStartedAt: 0,
  liveOpen: false,
  notice: "",
  draft: "",
  collapsed: readCache<Record<string, boolean>>("tau.collapsed") ?? {},
  addingProject: false,
  projectPath: "",
  pathSuggestions: [] as string[],
  projectError: "",
  projectMissing: false,
  connected: true,
  catchingUp: false,
  settingsOpen: false,
  settingsPage: "index" as SettingsPage,
  skills: { loaded: false, error: "", skills: [] as SkillView[], diagnostics: [] as SkillDiagnostic[] },
  projectSkills: { projectId: null as string | null, loading: false, error: "", skills: [] as SkillView[], diagnostics: [] as SkillDiagnostic[] },
  search: "",
  autoArchiveDays: 0,
  selecting: null as { scope: string; ids: string[] } | null,
  commands: [] as CommandInfo[],
  commandsFor: null as string | null,
  slashOpen: false,
  slashIndex: 0,
  renaming: null as { id: string; value: string } | null,
  sendMode: "followUp" as "followUp" | "steer",
  queue: { steering: [] as string[], followUp: [] as string[] },
  attachments: [] as { data: string; mimeType: string; name: string }[],
  askDraft: {} as Record<string, Record<string, string[]>>,
  askCustom: {} as Record<string, Record<string, string>>,
  lightbox: null as string | null,
  chatState: { model: null, thinkingLevel: "", thinkingLevels: [] } as ChatState,
  picker: {
    open: false,
    search: "",
    models: [] as ModelInfo[],
    loaded: false,
    error: "",
  },
  files: {
    open: false,
    path: "",
    entries: [] as FileEntry[],
    file: null as { path: string; content: string; truncated: boolean; binary: boolean; dirty: boolean } | null,
    error: "",
  },
  preview: { path: null as string | null, content: "", minimized: false, error: "", x: null as number | null, y: null as number | null },
  reviews: {
    snapshot: null as ReviewsSnapshot | null,
    config: null as PublicReviewsConfig | null,
    screen: "list" as "list" | "detail" | "plan",
    open: null as { repoPath: string; number: number } | null,
    detail: null as PrDetailView | null,
    detailLoading: false,
    loading: false,
    refreshing: false,
    search: "",
    othersOpen: false,
    worktrees: [] as WorktreeView[],
    starting: null as { action: "review" | "plan" | "apply" | "regenerate"; key: string } | null,
    mutating: null as { action: "approve" | "merge"; key: string } | null,
    error: "",
    notice: "",
  },
};


export function openSession(id: string | null): SessionInfo | undefined {
  return state.sessions.find((session) => session.id === id);
}
