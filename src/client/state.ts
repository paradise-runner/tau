export interface ModelInfo {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
}

export interface ChatState {
  model: ModelInfo | null;
  thinkingLevel: string;
  thinkingLevels: string[];
}

export interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: number;
}

export type SessionStatus = "done" | "waiting" | "error" | "stopped";

export interface SessionInfo {
  id: string;
  kind: "casual" | "project";
  projectId: string | null;
  cwd: string;
  title: string;
  updatedAt: number;
  archivedAt?: number;
  status?: SessionStatus;
  finishedAt?: number;
  readAt?: number;
  isStreaming?: boolean;
}

export type Block =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "toolCall"; id?: string; name: string; args: string }
  | { type: "image"; data?: string; mimeType?: string };

export interface AskOption {
  value: string;
  label: string;
  detail?: string;
}

export interface AskQuestion {
  id: string;
  question: string;
  detail?: string;
  options: AskOption[];
  multiple: boolean;
}

export interface AskRequest {
  askId: string;
  questions: AskQuestion[];
}

export interface Message {
  role: "user" | "assistant" | "toolResult" | "other";
  blocks: Block[];
  toolName?: string;
  toolCallId?: string;
  details?: unknown;
  isError?: boolean;
  errorMessage?: string;
  stopReason?: string;
  timestamp?: number;
}

export interface FileEntry {
  name: string;
  path: string;
  type: "file" | "dir";
}

export interface MessagesResponse {
  messages: Message[];
  isStreaming: boolean;
  cost?: number;
  context?: { tokens: number | null; percent: number | null; contextWindow: number } | null;
}

export interface CommandInfo {
  name: string;
  description: string;
  argumentHint?: string;
  source: string;
}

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
  tab: "casual" as "casual" | "projects",
  projects: [] as Project[],
  sessions: [] as SessionInfo[],
  openSessionId: null as string | null,
  messages: [] as Message[],
  streaming: false,
  sessionCost: 0,
  contextUsage: null as { tokens: number | null; percent: number | null; contextWindow: number } | null,
  live: { text: "", thinking: "", status: "", tool: "" },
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
  settingsOpen: false,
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
};


export function openSession(id: string | null): SessionInfo | undefined {
  return state.sessions.find((session) => session.id === id);
}
