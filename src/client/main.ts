import { isSvgPath, normalizeSvgPath, svgPathFromToolArgs } from "../svg.ts";
import {
  applyTheme,
  blocksText,
  esc,
  getDefaultModel,
  getDefaultThinking,
  getFavModels,
  getPathRoot,
  getSendKey,
  icon,
  isTouch,
  THEME_COLORS,
} from "./ui.ts";
import {
  openSession,
  readCache,
  state,
  writeCache,
  type AskRequest,
  type Block,
  type ChatState,
  type CommandInfo,
  type FileEntry,
  type Message,
  type MessagesResponse,
  type ModelInfo,
  type Project,
  type SessionInfo,
} from "./state.ts";
import { chatHtml, filteredCommands, findAsk, slashQuery } from "./views/chat.ts";
import { filesHtml } from "./views/files.ts";
import { casualTabHtml, projectsTabHtml } from "./views/list.ts";
import { pickerHtml } from "./views/picker.ts";
import { settingsHtml } from "./views/settings.ts";

function schedulePathSuggestions(): void {
  if (pathSuggestTimer !== null) clearTimeout(pathSuggestTimer);
  pathSuggestTimer = window.setTimeout(() => {
    pathSuggestTimer = null;
    void loadPathSuggestions();
  }, 120);
}

async function loadPathSuggestions(): Promise<void> {
  const query = encodeURIComponent(state.projectPath);
  const root = encodeURIComponent(getPathRoot());
  const result = await api<{ dirs: string[] }>(`/api/dirs?q=${query}&root=${root}`).catch(() => ({ dirs: [] }));
  state.pathSuggestions = result.dirs;
  render();
}


async function applyNewChatDefaults(sessionId: string): Promise<void> {
  const model = getDefaultModel();
  const thinking = getDefaultThinking();
  const slash = model.indexOf("/");
  if (slash > 0) {
    const provider = model.slice(0, slash);
    const id = model.slice(slash + 1);
    await api(`/api/sessions/${encodeURIComponent(sessionId)}/model`, {
      method: "POST",
      body: JSON.stringify({ provider, id }),
    }).catch(() => undefined);
  }
  if (thinking !== "") {
    await api(`/api/sessions/${encodeURIComponent(sessionId)}/thinking`, {
      method: "POST",
      body: JSON.stringify({ level: thinking }),
    }).catch(() => undefined);
  }
  if (state.openSessionId === sessionId) await refreshChatState();
}


const MESSAGE_CACHE_INDEX = "tau.cache.message-index";

function cacheMessages(id: string, messages: Message[]): void {
  if (JSON.stringify(messages).length > 1_500_000) return;
  const index = readCache<string[]>(MESSAGE_CACHE_INDEX) ?? [];
  const next = [id, ...index.filter((item) => item !== id)].slice(0, 12);
  for (const dropped of index) {
    if (!next.includes(dropped)) localStorage.removeItem(`tau.cache.messages.${dropped}`);
  }
  writeCache(MESSAGE_CACHE_INDEX, next);
  writeCache(`tau.cache.messages.${id}`, messages);
}

function dropCachedMessages(id: string): void {
  localStorage.removeItem(`tau.cache.messages.${id}`);
  localStorage.removeItem(`tau.cache.cost.${id}`);
  localStorage.removeItem(`tau.preview.${id}`);
  const index = readCache<string[]>(MESSAGE_CACHE_INDEX) ?? [];
  writeCache(MESSAGE_CACHE_INDEX, index.filter((item) => item !== id));
}


interface SavedPreview {
  path: string;
  minimized: boolean;
  x: number | null;
  y: number | null;
}

function savePreview(): void {
  const id = state.openSessionId;
  if (id === null) return;
  if (state.preview.path === null) {
    localStorage.removeItem(`tau.preview.${id}`);
    return;
  }
  writeCache(`tau.preview.${id}`, {
    path: state.preview.path,
    minimized: state.preview.minimized,
    x: state.preview.x,
    y: state.preview.y,
  } satisfies SavedPreview);
}

let pathSuggestTimer: number | null = null;

const root = document.getElementById("app") as HTMLElement;


async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof body["error"] === "string" ? body["error"] : `Request failed (${response.status})`);
  return body as T;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function saveLocation(): void {
  writeCache("tau.location", { tab: state.tab, sessionId: state.openSessionId });
}


function pickCommand(name: string): void {
  state.draft = `/${name} `;
  state.slashOpen = false;
  state.slashIndex = 0;
  if (state.openSessionId !== null) localStorage.setItem(`tau.draft.${state.openSessionId}`, state.draft);
  render();
  const composer = document.getElementById("composer") as HTMLTextAreaElement | null;
  if (composer !== null) {
    composer.focus();
    composer.setSelectionRange(composer.value.length, composer.value.length);
  }
}


async function submitAsk(ask: AskRequest, draft: Record<string, string[]>): Promise<void> {
  const id = state.openSessionId;
  if (id === null) return;
  const lines = [`[ask_user:${ask.askId}]`];
  for (const question of ask.questions) {
    const picked = draft[question.id] ?? [];
    const labels = question.options.filter((option) => picked.includes(option.value)).map((option) => option.label);
    lines.push(`- ${question.question}: ${labels.length === 0 ? "(unanswered)" : labels.join(", ")}`);
  }
  delete state.askDraft[ask.askId];
  render();
  try {
    await api(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text: lines.join("\n"), images: [], mode: "followUp" }),
    });
    void refreshMessages();
  } catch (error) {
    state.notice = errorMessage(error);
    render();
  }
}

function render(): void {
  const activeBefore = document.activeElement as HTMLElement | null;
  const activeId = activeBefore?.id ?? "";
  const selectionStart = activeBefore instanceof HTMLTextAreaElement || activeBefore instanceof HTMLInputElement ? activeBefore.selectionStart : null;
  const transcriptBefore = document.getElementById("transcript");
  const sameChat = transcriptBefore !== null && transcriptBefore.dataset["session"] === (state.openSessionId ?? "");
  const scrollTopBefore = transcriptBefore?.scrollTop ?? 0;
  const nearBottom =
    transcriptBefore === null ||
    transcriptBefore.scrollHeight - transcriptBefore.scrollTop - transcriptBefore.clientHeight < 140;

  const chatOpen = state.openSessionId !== null;
  const view = state.settingsOpen
    ? settingsHtml()
    : chatOpen
      ? chatHtml()
      : state.tab === "casual"
        ? casualTabHtml()
        : projectsTabHtml();
  const banner = state.connected ? "" : `<div class="conn-banner">Reconnecting…</div>`;
  root.innerHTML = `${banner}<div class="shell ${state.settingsOpen ? "settings-open" : chatOpen ? "chat-open" : ""}">
    <nav class="rail">
      <button class="tab ${!state.settingsOpen && state.tab === "casual" ? "active" : ""}" data-action="tab" data-tab="casual">${icon("chat", "sm")}Casual</button>
      <button class="tab ${!state.settingsOpen && state.tab === "projects" ? "active" : ""}" data-action="tab" data-tab="projects">${icon("folder", "sm")}Projects</button>
      <button class="tab settings-tab ${state.settingsOpen ? "active" : ""}" data-action="open-settings" aria-label="Settings">${icon("settings", "sm")}<span class="tab-label">Settings</span></button>
    </nav>
    <main class="main">${view}</main>
    ${filesHtml()}
    ${pickerHtml()}
    ${state.lightbox === null ? "" : `<div class="lightbox" data-action="close-lightbox"><img src="${esc(state.lightbox)}" alt="Image preview" /></div>`}
  </div>`;

  if (activeId !== "") {
    const next = document.getElementById(activeId);
    if (next !== null) {
      next.focus();
      if (next instanceof HTMLTextAreaElement || next instanceof HTMLInputElement) {
        if (selectionStart !== null) next.setSelectionRange(selectionStart, selectionStart);
      }
    }
  }
  const transcriptAfter = document.getElementById("transcript");
  if (transcriptAfter !== null) {
    if (nearBottom) transcriptAfter.scrollTop = transcriptAfter.scrollHeight;
    else if (sameChat) transcriptAfter.scrollTop = scrollTopBefore;
  }
  updateLiveDom();
  updateJumpButton();
  const previewPanel = document.querySelector(".preview-float") as HTMLElement | null;
  const previewChat = previewPanel?.closest(".chat") as HTMLElement | null;
  if (previewPanel !== null && previewChat !== null && state.preview.x !== null && state.preview.y !== null) {
    const x = Math.min(Math.max(0, state.preview.x), Math.max(0, previewChat.clientWidth - previewPanel.offsetWidth));
    const y = Math.min(Math.max(0, state.preview.y), Math.max(0, previewChat.clientHeight - previewPanel.offsetHeight));
    if (x !== state.preview.x || y !== state.preview.y) {
      state.preview.x = x;
      state.preview.y = y;
      previewPanel.style.left = `${x}px`;
      previewPanel.style.top = `${y}px`;
      previewPanel.style.right = "auto";
    }
  }
  const composer = document.getElementById("composer") as HTMLTextAreaElement | null;
  if (composer !== null) {
    composer.style.height = "auto";
    composer.style.height = `${Math.min(composer.scrollHeight, 140)}px`;
  }
}

async function refreshProjects(): Promise<void> {
  try {
    const result = await api<{ projects: Project[] }>("/api/projects");
    state.projects = result.projects;
    writeCache("tau.cache.projects", state.projects);
  } catch (error) {
    state.projectError = errorMessage(error);
  }
}

async function refreshSessions(): Promise<void> {
  try {
    const result = await api<{ sessions: SessionInfo[] }>("/api/sessions");
    state.sessions = result.sessions;
    writeCache("tau.cache.sessions", state.sessions);
    render();
  } catch {
    // Gateway or daemon briefly unavailable; cached lists and the next event cover it.
  }
}

async function refreshCommands(id: string): Promise<void> {
  try {
    const result = await api<{ commands: CommandInfo[] }>(`/api/sessions/${encodeURIComponent(id)}/commands`);
    if (state.openSessionId !== id) return;
    state.commands = result.commands;
    state.commandsFor = id;
    if (state.slashOpen) render();
  } catch {
    // Command list is optional; typing still sends raw text.
  }
}

async function refreshMessages(): Promise<void> {
  const id = state.openSessionId;
  if (id === null) return;
  try {
    const result = await api<MessagesResponse>(`/api/sessions/${encodeURIComponent(id)}/messages`);
    if (state.openSessionId !== id) return;
    state.messages = result.messages;
    state.streaming = result.isStreaming;
    state.sessionCost = typeof result.cost === "number" ? result.cost : 0;
    state.contextUsage = result.context ?? null;
    cacheMessages(id, result.messages);
    writeCache(`tau.cache.cost.${id}`, state.sessionCost);
    const last = result.messages[result.messages.length - 1];
    if (result.isStreaming && last?.role === "assistant" && last.stopReason !== "toolUse") {
      state.live.text = blocksText(last.blocks);
      state.live.thinking = last.blocks
        .filter((block): block is { type: "thinking"; text: string } => block.type === "thinking")
        .map((block) => block.text)
        .join("\n");
      state.messages = result.messages.slice(0, -1);
    }
    state.live.status = result.isStreaming ? "Working" : "";
    render();
  } catch (error) {
    state.notice = errorMessage(error);
    render();
  }
}

function updateJumpButton(): void {
  const transcript = document.getElementById("transcript");
  const button = document.getElementById("jump-btn") as HTMLElement | null;
  if (transcript === null || button === null) return;
  button.hidden = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <= 240;
}

/** Update the streaming bubble in place; called per delta so the transcript DOM is not rebuilt. */
function updateLiveDom(): void {
  const bubble = document.getElementById("live-msg");
  if (bubble === null) return;
  const show = state.streaming && (state.live.status !== "" || state.live.thinking !== "" || state.live.text !== "");
  bubble.hidden = !show;
  if (!show) return;
  const transcript = document.getElementById("transcript");
  const stick = transcript !== null && transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 160;
  const status = document.getElementById("live-status");
  if (status !== null) {
    status.textContent = state.live.status;
    status.hidden = state.live.status === "";
  }
  const thinking = document.getElementById("live-thinking");
  const thinkingText = document.getElementById("live-thinking-text");
  if (thinking !== null && thinkingText !== null) {
    const hasThinking = state.live.thinking !== "";
    thinking.hidden = !hasThinking;
    if (hasThinking) {
      (thinking as HTMLDetailsElement).open = true;
      thinkingText.textContent = state.live.thinking;
    }
  }
  const text = document.getElementById("live-text");
  if (text !== null) {
    text.hidden = state.live.text === "";
    if (state.live.text !== "") text.textContent = state.live.text;
  }
  if (stick && transcript !== null) transcript.scrollTop = transcript.scrollHeight;
}

async function refreshChatState(): Promise<void> {
  const id = state.openSessionId;
  if (id === null) return;
  try {
    const result = await api<ChatState>(`/api/sessions/${encodeURIComponent(id)}/state`);
    if (state.openSessionId !== id) return;
    state.chatState = result;
    render();
  } catch {
    // State stays at its previous value; the picker can retry.
  }
}

async function openChat(id: string): Promise<void> {
  state.openSessionId = id;
  saveLocation();
  state.messages = readCache<Message[]>(`tau.cache.messages.${id}`) ?? [];
  state.streaming = false;
  state.sessionCost = readCache<number>(`tau.cache.cost.${id}`) ?? 0;
  state.contextUsage = null;
  state.live = { text: "", thinking: "", status: "" };
  state.notice = "";
  state.renaming = null;
  state.queue = { steering: [], followUp: [] };
  state.attachments = [];
  state.sendMode = "followUp";
  state.slashOpen = false;
  state.slashIndex = 0;
  state.lightbox = null;
  state.askDraft = {};
  state.commands = state.commandsFor === id ? state.commands : [];
  state.draft = localStorage.getItem(`tau.draft.${id}`) ?? "";
  state.chatState = { model: null, thinkingLevel: "", thinkingLevels: [] };
  state.picker = { open: false, search: "", models: state.picker.models, loaded: state.picker.loaded, error: "" };
  state.files = { open: false, path: "", entries: [], file: null, error: "" };
  const savedPreview = readCache<Partial<SavedPreview>>(`tau.preview.${id}`);
  const savedProject = state.projects.find((project) => project.id === openSession(id)?.projectId);
  const restoredPath = savedPreview !== null && typeof savedPreview.path === "string"
    ? normalizeSvgPath(savedPreview.path, savedProject?.path)
    : null;
  if (savedPreview !== null && restoredPath !== null) {
    state.preview = {
      path: restoredPath,
      content: "",
      minimized: savedPreview.minimized === true,
      error: "",
      x: typeof savedPreview.x === "number" ? savedPreview.x : null,
      y: typeof savedPreview.y === "number" ? savedPreview.y : null,
    };
  } else {
    state.preview = { path: null, content: "", minimized: false, error: "", x: null, y: null };
  }
  render();
  await Promise.all([refreshMessages(), refreshChatState(), refreshCommands(id)]);
  if (state.openSessionId === id && state.preview.path !== null) void refreshPreview();
}

async function commitRename(): Promise<void> {
  const renaming = state.renaming;
  if (renaming === null) return;
  state.renaming = null;
  const title = renaming.value.trim();
  const session = openSession(renaming.id);
  if (title === "" || session?.title === title) {
    render();
    return;
  }
  if (session !== undefined) session.title = title;
  render();
  try {
    await api(`/api/sessions/${encodeURIComponent(renaming.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    });
  } catch (error) {
    state.notice = errorMessage(error);
    render();
  }
  void refreshSessions();
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not read file."));
    reader.readAsDataURL(file);
  });
}

async function addImageFiles(files: File[]): Promise<void> {
  const next = [...state.attachments];
  for (const file of files) {
    if (!file.type.startsWith("image/")) continue;
    if (file.size > 10 * 1024 * 1024) {
      state.notice = `${file.name} is larger than 10 MB.`;
      continue;
    }
    try {
      next.push({ data: await fileToBase64(file), mimeType: file.type, name: file.name });
    } catch (error) {
      state.notice = errorMessage(error);
    }
  }
  state.attachments = next;
  render();
}

async function sendPrompt(): Promise<void> {
  const id = state.openSessionId;
  if (id === null) return;
  const text = state.draft.trim();
  const images = state.attachments.map(({ data, mimeType }) => ({ data, mimeType }));
  if (text === "" && images.length === 0) return;
  const wasStreaming = state.streaming;
  state.draft = "";
  state.slashOpen = false;
  state.attachments = [];
  localStorage.removeItem(`tau.draft.${id}`);
  state.notice = "";
  if (!wasStreaming) {
    const blocks: Block[] = [];
    if (text !== "") blocks.push({ type: "text", text });
    for (let index = 0; index < images.length; index++) blocks.push({ type: "image" });
    state.messages = [...state.messages, { role: "user", blocks }];
    state.streaming = true;
  }
  render();
  try {
    await api(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text, images, mode: state.sendMode }),
    });
    void refreshSessions();
  } catch (error) {
    state.notice = errorMessage(error);
    state.streaming = false;
    render();
  }
}

async function loadDir(path: string): Promise<void> {
  const session = openSession(state.openSessionId);
  if (session?.projectId == null) return;
  try {
    const result = await api<{ entries: FileEntry[] }>(
      `/api/projects/${encodeURIComponent(session.projectId)}/files?path=${encodeURIComponent(path)}`,
    );
    state.files.path = path;
    state.files.entries = result.entries;
    state.files.file = null;
    state.files.error = "";
  } catch (error) {
    state.files.error = errorMessage(error);
  }
  render();
}

async function openFile(path: string): Promise<void> {
  const session = openSession(state.openSessionId);
  if (session?.projectId == null) return;
  try {
    const result = await api<{ content: string; truncated: boolean; binary: boolean }>(
      `/api/projects/${encodeURIComponent(session.projectId)}/file?path=${encodeURIComponent(path)}`,
    );
    state.files.file = { path, ...result, dirty: false };
    state.files.error = "";
  } catch (error) {
    state.files.error = errorMessage(error);
  }
  render();
}

async function saveFile(): Promise<void> {
  const session = openSession(state.openSessionId);
  const file = state.files.file;
  if (session?.projectId == null || file === null) return;
  try {
    await api(`/api/projects/${encodeURIComponent(session.projectId)}/file`, {
      method: "PUT",
      body: JSON.stringify({ path: file.path, content: file.content }),
    });
    file.dirty = false;
    state.notice = "";
  } catch (error) {
    state.files.error = errorMessage(error);
  }
  render();
}

async function refreshOpenSvg(): Promise<void> {
  const session = openSession(state.openSessionId);
  const file = state.files.file;
  if (session?.projectId == null || file === null || file.dirty || !isSvgPath(file.path)) return;
  try {
    const result = await api<{ content: string; truncated: boolean; binary: boolean }>(
      `/api/projects/${encodeURIComponent(session.projectId)}/file?path=${encodeURIComponent(file.path)}`,
    );
    const current = state.files.file;
    if (current === null || current.path !== file.path || current.dirty) return;
    if (result.content === current.content && result.truncated === current.truncated && result.binary === current.binary) return;
    state.files.file = { ...current, ...result };
    render();
  } catch {
    // File may be mid-write; keep the last good preview.
  }
}

function openProjectPath(): string | undefined {
  const session = openSession(state.openSessionId);
  return state.projects.find((project) => project.id === session?.projectId)?.path;
}

async function refreshPreview(): Promise<void> {
  const preview = state.preview;
  const session = openSession(state.openSessionId);
  if (preview.path === null || session?.projectId == null) return;
  try {
    const result = await api<{ content: string; truncated: boolean; binary: boolean }>(
      `/api/projects/${encodeURIComponent(session.projectId)}/file?path=${encodeURIComponent(preview.path)}`,
    );
    if (state.preview.path !== preview.path) return;
    const nextContent = result.binary ? "" : result.content;
    const nextError = result.binary ? "Binary file — not shown." : "";
    // A write can briefly truncate the file; keep the last rendered SVG instead of flashing empty.
    if (!result.binary && nextContent === "" && state.preview.content !== "") return;
    if (state.preview.content === nextContent && state.preview.error === nextError) return;
    state.preview.content = nextContent;
    state.preview.error = nextError;
    render();
  } catch {
    // Keep the preview open with the last good content if a read fails mid-write.
  }
}

// While the agent is running, poll so long-running tools update open previews too.
window.setInterval(() => {
  if (!state.streaming) return;
  if (state.files.open) void refreshOpenSvg();
  if (state.preview.path !== null) void refreshPreview();
}, 1000);

function handleSocketMessage(raw: string): void {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return;
  }
  if (message["type"] === "sessions_changed") {
    void refreshSessions();
    return;
  }
  if (message["type"] !== "session_event" || message["sessionId"] !== state.openSessionId) return;
  const event = message["event"] as Record<string, unknown>;
  switch (event["type"]) {
    case "agent_start":
      state.streaming = true;
      state.live = { text: "", thinking: "", status: "Working" };
      state.notice = "";
      render();
      break;
    case "message_update": {
      const update = event["assistantMessageEvent"] as Record<string, unknown> | undefined;
      if (update?.["type"] === "text_delta" && typeof update["delta"] === "string") {
        state.live.text += update["delta"];
        updateLiveDom();
      } else if (update?.["type"] === "thinking_delta" && typeof update["delta"] === "string") {
        state.live.thinking += update["delta"];
        updateLiveDom();
      }
      break;
    }
    case "tool_execution_start": {
      state.live.status = `Running ${String(event["toolName"] ?? "tool")}`;
      updateLiveDom();
      const projectPath = openProjectPath();
      const svgPath = projectPath === undefined ? null : svgPathFromToolArgs(event["args"], projectPath);
      if (svgPath !== null) {
        if (state.preview.path !== svgPath) {
          state.preview = { path: svgPath, content: "", minimized: false, error: "", x: state.preview.x, y: state.preview.y };
        }
        savePreview();
        render();
        void refreshPreview();
      }
      break;
    }
    case "tool_execution_end":
      state.live.status = "Thinking";
      updateLiveDom();
      void refreshMessages();
      void refreshOpenSvg();
      void refreshPreview();
      break;
    case "message_end": {
      const finished = event["message"] as Record<string, unknown> | undefined;
      if (finished?.["role"] === "assistant") {
        state.live.text = "";
        state.live.thinking = "";
      }
      void refreshMessages();
      break;
    }
    case "queue_update":
      state.queue = {
        steering: Array.isArray(event["steering"]) ? event["steering"].map(String) : [],
        followUp: Array.isArray(event["followUp"]) ? event["followUp"].map(String) : [],
      };
      render();
      break;
    case "agent_settled":
      state.streaming = false;
      state.live = { text: "", thinking: "", status: "" };
      state.queue = { steering: [], followUp: [] };
      if (state.openSessionId !== null) void refreshCommands(state.openSessionId);
      void refreshMessages();
      void refreshOpenSvg();
      void refreshPreview();
      render();
      break;
    case "auto_retry_start":
      state.live.status = `Retrying (${String(event["attempt"])}/${String(event["maxAttempts"])})`;
      updateLiveDom();
      break;
    case "thinking_level_changed":
      state.chatState = { ...state.chatState, thinkingLevel: String(event["level"]) };
      render();
      break;
    case "tau_notice":
      state.notice = String(event["message"] ?? "Unknown error");
      state.streaming = false;
      state.live = { text: "", thinking: "", status: "" };
      void refreshMessages();
      render();
      break;
  }
}

let socket: WebSocket | null = null;
let reconnectTimer: number | null = null;

function scheduleReconnect(): void {
  if (reconnectTimer !== null) clearTimeout(reconnectTimer);
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    void refreshSessions();
    connectSocket();
  }, 1500);
}

function connectSocket(): void {
  if (socket !== null && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const current = new WebSocket(`${protocol}//${location.host}/ws`);
  socket = current;
  current.onopen = () => {
    if (socket !== current) return;
    const wasDisconnected = !state.connected;
    state.connected = true;
    void refreshSessions();
    if (state.openSessionId !== null) void refreshMessages();
    if (wasDisconnected) render();
  };
  current.onmessage = (event) => handleSocketMessage(String(event.data));
  current.onerror = () => current.close();
  current.onclose = () => {
    if (socket !== current) return;
    socket = null;
    if (state.connected) {
      state.connected = false;
      render();
    }
    scheduleReconnect();
  };
}

// iOS Safari freezes sockets in the background without reliably firing onclose, so reconnect fresh on return.
function reconnectNow(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const previous = socket;
  socket = null;
  if (previous !== null) {
    previous.onclose = null;
    previous.onerror = null;
    previous.onmessage = null;
    previous.close();
  }
  connectSocket();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") reconnectNow();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) reconnectNow();
});

root.addEventListener("click", (event) => {
  const targetElement = event.target as HTMLElement;
  const clickedImage = targetElement.closest("img");
  if (clickedImage !== null && clickedImage.closest(".lightbox") === null) {
    const src = clickedImage.getAttribute("src");
    if (src !== null) {
      state.lightbox = src;
      render();
      return;
    }
  }
  const target = targetElement.closest("[data-action]") as HTMLElement | null;
  if (target === null) return;
  const action = target.dataset["action"];
  const id = target.dataset["id"] ?? "";
  if (action === "tab") {
    state.tab = target.dataset["tab"] === "projects" ? "projects" : "casual";
    state.settingsOpen = false;
    state.openSessionId = null;
    state.files.open = false;
    saveLocation();
    render();
  } else if (action === "open-session") {
    void openChat(id);
  } else if (action === "new-casual") {
    void api<{ session: SessionInfo }>("/api/sessions", { method: "POST", body: JSON.stringify({}) })
      .then(async (result) => {
        await refreshSessions();
        await openChat(result.session.id);
        await applyNewChatDefaults(result.session.id);
      })
      .catch((error: unknown) => {
        state.notice = errorMessage(error);
        render();
      });
  } else if (action === "new-session") {
    void api<{ session: SessionInfo }>("/api/sessions", { method: "POST", body: JSON.stringify({ projectId: id }) })
      .then(async (result) => {
        await refreshSessions();
        await openChat(result.session.id);
        await applyNewChatDefaults(result.session.id);
      })
      .catch((error: unknown) => {
        state.notice = errorMessage(error);
        render();
      });
  } else if (action === "toggle-project") {
    state.collapsed[id] = state.collapsed[id] !== true;
    localStorage.setItem("tau.collapsed", JSON.stringify(state.collapsed));
    render();
  } else if (action === "delete-session") {
    if (!confirm("Delete this session?")) return;
    void api(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }).then(async () => {
      if (state.openSessionId === id) {
        state.openSessionId = null;
        saveLocation();
      }
      dropCachedMessages(id);
      await refreshSessions();
      render();
    });
  } else if (action === "add-project") {
    state.addingProject = true;
    state.projectError = "";
    state.pathSuggestions = [];
    render();
    document.getElementById("project-path")?.focus();
    void loadPathSuggestions();
  } else if (action === "pick-path") {
    const path = target.dataset["path"] ?? "";
    state.projectPath = path.endsWith("/") ? path : `${path}/`;
    render();
    void loadPathSuggestions();
    document.getElementById("project-path")?.focus();
  } else if (action === "back") {
    state.openSessionId = null;
    state.files.open = false;
    saveLocation();
    render();
    void refreshSessions();
  } else if (action === "send") {
    void sendPrompt();
  } else if (action === "stop") {
    const sessionId = state.openSessionId;
    if (sessionId !== null) {
      void api(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, { method: "POST" }).catch((error: unknown) => {
        state.notice = errorMessage(error);
        render();
      });
    }
  } else if (action === "open-files") {
    state.files.open = true;
    state.files.error = "";
    void loadDir("");
  } else if (action === "reveal-preview-file") {
    const path = state.preview.path;
    if (path !== null) {
      state.files.open = true;
      state.files.error = "";
      state.files.file = null;
      const slash = path.lastIndexOf("/");
      void loadDir(slash === -1 ? "" : path.slice(0, slash));
    }
  } else if (action === "close-files") {
    state.files.open = false;
    state.files.file = null;
    render();
  } else if (action === "open-dir") {
    void loadDir(target.dataset["path"] ?? "");
  } else if (action === "open-file") {
    void openFile(target.dataset["path"] ?? "");
  } else if (action === "close-file") {
    state.files.file = null;
    render();
  } else if (action === "toggle-preview") {
    state.preview.minimized = !state.preview.minimized;
    savePreview();
    render();
  } else if (action === "close-preview") {
    state.preview = { path: null, content: "", minimized: false, error: "", x: null, y: null };
    savePreview();
    render();
  } else if (action === "save-file") {
    void saveFile();
  } else if (action === "open-picker") {
    state.picker.open = true;
    state.picker.error = "";
    render();
    if (!state.picker.loaded) {
      void api<{ models: ModelInfo[] }>("/api/models")
        .then((result) => {
          state.picker.models = result.models;
          state.picker.loaded = true;
          render();
        })
        .catch((error: unknown) => {
          state.picker.error = errorMessage(error);
          render();
        });
    }
  } else if (action === "close-picker") {
    state.picker.open = false;
    state.picker.search = "";
    render();
  } else if (action === "set-model") {
    const sessionId = state.openSessionId;
    if (sessionId !== null) {
      state.picker.error = "";
      void api<ChatState>(`/api/sessions/${encodeURIComponent(sessionId)}/model`, {
        method: "POST",
        body: JSON.stringify({ provider: target.dataset["provider"], id: target.dataset["model"] }),
      })
        .then((result) => {
          state.chatState = result;
          render();
        })
        .catch((error: unknown) => {
          state.picker.error = errorMessage(error);
          render();
        });
    }
  } else if (action === "set-thinking") {
    const sessionId = state.openSessionId;
    if (sessionId !== null) {
      state.picker.error = "";
      void api<ChatState>(`/api/sessions/${encodeURIComponent(sessionId)}/thinking`, {
        method: "POST",
        body: JSON.stringify({ level: target.dataset["level"] }),
      })
        .then((result) => {
          state.chatState = result;
          render();
        })
        .catch((error: unknown) => {
          state.picker.error = errorMessage(error);
          render();
        });
    }
  } else if (action === "copy-message") {
    const index = Number(target.dataset["index"] ?? "-1");
    const message = state.messages[index];
    if (message !== undefined) {
      const original = target.textContent ?? "Copy";
      void navigator.clipboard.writeText(blocksText(message.blocks)).then(() => {
        target.textContent = "Copied";
        setTimeout(() => {
          target.textContent = original;
        }, 900);
      });
    }
  } else if (action === "jump-bottom") {
    const transcript = document.getElementById("transcript");
    transcript?.scrollTo({ top: transcript.scrollHeight, behavior: "smooth" });
  } else if (action === "start-rename") {
    const session = openSession(state.openSessionId);
    if (session !== undefined) {
      state.renaming = { id: session.id, value: session.title };
      render();
      const input = document.getElementById("rename-input") as HTMLInputElement | null;
      input?.focus();
      input?.select();
    }
  } else if (action === "attach") {
    (document.getElementById("file-input") as HTMLInputElement | null)?.click();
  } else if (action === "remove-attachment") {
    const index = Number(target.dataset["index"] ?? "-1");
    state.attachments = state.attachments.filter((_, itemIndex) => itemIndex !== index);
    render();
  } else if (action === "send-mode") {
    state.sendMode = target.dataset["mode"] === "steer" ? "steer" : "followUp";
    render();
  } else if (action === "set-theme") {
    const choice = target.dataset["themeChoice"];
    if (choice === "light" || choice === "dark" || choice === "system") {
      localStorage.setItem("tau.theme", choice);
      applyTheme();
      render();
    }
  } else if (action === "set-theme-color") {
    const value = target.dataset["value"];
    if (THEME_COLORS.some((color) => color.id === value)) {
      localStorage.setItem("tau.themeColor", value!);
      applyTheme();
      render();
    }
  } else if (action === "open-settings") {
    state.settingsOpen = true;
    render();
    if (!state.picker.loaded) {
      void api<{ models: ModelInfo[] }>("/api/models")
        .then((result) => {
          state.picker.models = result.models;
          state.picker.loaded = true;
          render();
        })
        .catch(() => undefined);
    }
  } else if (action === "set-send-key") {
    const value = target.dataset["value"] === "meta" ? "meta" : "enter";
    localStorage.setItem("tau.sendKey", value);
    render();
  } else if (action === "set-thinking-pref") {
    const value = target.dataset["value"];
    if (value === "hidden" || value === "collapsed" || value === "expanded") {
      localStorage.setItem("tau.thinking", value);
      render();
    }
  } else if (action === "toggle-fav") {
    const key = `${target.dataset["provider"] ?? ""}/${target.dataset["model"] ?? ""}`;
    const favs = getFavModels();
    localStorage.setItem("tau.favModels", JSON.stringify(favs.includes(key) ? favs.filter((item) => item !== key) : [...favs, key]));
    render();
  } else if (action === "pick-command") {
    pickCommand(target.dataset["command"] ?? "");
  } else if (action === "close-lightbox") {
    state.lightbox = null;
    render();
  } else if (action === "ask-pick") {
    const askId = target.dataset["ask"] ?? "";
    const questionId = target.dataset["q"] ?? "";
    const value = target.dataset["value"] ?? "";
    const ask = findAsk(askId);
    const question = ask?.questions.find((item) => item.id === questionId);
    if (ask !== undefined && question !== undefined) {
      const draft = { ...(state.askDraft[askId] ?? {}) };
      const picked = draft[questionId] ?? [];
      if (question.multiple) {
        draft[questionId] = picked.includes(value) ? picked.filter((item) => item !== value) : [...picked, value];
        state.askDraft = { ...state.askDraft, [askId]: draft };
        render();
      } else {
        draft[questionId] = [value];
        state.askDraft = { ...state.askDraft, [askId]: draft };
        if (ask.questions.length === 1) void submitAsk(ask, draft);
        else render();
      }
    }
  } else if (action === "ask-submit") {
    const askId = target.dataset["ask"] ?? "";
    const ask = findAsk(askId);
    if (ask !== undefined) void submitAsk(ask, state.askDraft[askId] ?? {});
  } else if (action === "ask-skip") {
    const askId = target.dataset["ask"] ?? "";
    const ask = findAsk(askId);
    if (ask !== undefined) void submitAsk(ask, {});
  }
});

root.addEventListener("pointerdown", (event) => {
  const target = event.target as HTMLElement;
  const head = target.closest(".preview-head") as HTMLElement | null;
  if (head === null || target.closest("button") !== null) return;
  const container = head.closest(".chat") as HTMLElement | null;
  const panel = head.closest(".preview-float") as HTMLElement | null;
  if (container === null || panel === null) return;
  event.preventDefault();
  const containerRect = container.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  const offsetX = event.clientX - panelRect.left;
  const offsetY = event.clientY - panelRect.top;
  panel.classList.add("dragging");
  const onMove = (move: PointerEvent) => {
    const current = document.querySelector(".preview-float") as HTMLElement | null;
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const maxLeft = Math.max(0, containerRect.width - width);
    const maxTop = Math.max(0, containerRect.height - height);
    const left = Math.min(Math.max(0, move.clientX - containerRect.left - offsetX), maxLeft);
    const top = Math.min(Math.max(0, move.clientY - containerRect.top - offsetY), maxTop);
    state.preview.x = left;
    state.preview.y = top;
    if (current !== null) {
      current.style.left = `${left}px`;
      current.style.top = `${top}px`;
      current.style.right = "auto";
    }
  };
  const onUp = () => {
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onUp);
    document.removeEventListener("pointercancel", onUp);
    document.querySelector(".preview-float")?.classList.remove("dragging");
    savePreview();
  };
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onUp);
  document.addEventListener("pointercancel", onUp);
});

root.addEventListener("submit", (event) => {
  const form = (event.target as HTMLElement).closest("form[data-action='submit-project']");
  if (form === null) return;
  event.preventDefault();
  state.projectError = "";
  void api<{ project: Project }>("/api/projects", { method: "POST", body: JSON.stringify({ path: state.projectPath }) })
    .then(async () => {
      state.addingProject = false;
      state.projectPath = "";
      state.pathSuggestions = [];
      await refreshProjects();
      render();
    })
    .catch((error: unknown) => {
      state.projectError = errorMessage(error);
      render();
    });
});

root.addEventListener("input", (event) => {
  const target = event.target as HTMLElement;
  if (target.id === "composer") {
    const wasOpen = state.slashOpen;
    state.draft = (target as HTMLTextAreaElement).value;
    if (state.openSessionId !== null) localStorage.setItem(`tau.draft.${state.openSessionId}`, state.draft);
    const composer = target as HTMLTextAreaElement;
    composer.style.height = "auto";
    composer.style.height = `${Math.min(composer.scrollHeight, 140)}px`;
    state.slashOpen = slashQuery(state.draft) !== null;
    state.slashIndex = 0;
    if (state.slashOpen || wasOpen) render();
  } else if (target.id === "project-path") {
    state.projectPath = (target as HTMLInputElement).value;
    schedulePathSuggestions();
  } else if (target.id === "paths-root-input") {
    const value = (target as HTMLInputElement).value.trim();
    if (value === "") localStorage.removeItem("tau.pathRoot");
    else localStorage.setItem("tau.pathRoot", value);
  } else if (target.id === "model-search") {
    state.picker.search = (target as HTMLInputElement).value;
    render();
  } else if (target.id === "session-search") {
    state.search = (target as HTMLInputElement).value;
    render();
  } else if (target.id === "rename-input" && state.renaming !== null) {
    state.renaming = { ...state.renaming, value: (target as HTMLInputElement).value };
  } else if (target.id === "file-editor" && state.files.file !== null) {
    state.files.file.content = (target as HTMLTextAreaElement).value;
    state.files.file.dirty = true;
    if (isSvgPath(state.files.file.path)) {
      const preview = document.querySelector(".svg-preview img") as HTMLImageElement | null;
      if (preview !== null) preview.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(state.files.file.content)}`;
    }
  }
});

root.addEventListener("scroll", updateJumpButton, true);

root.addEventListener("paste", (event) => {
  const target = event.target as HTMLElement;
  if (target.id !== "composer") return;
  const files: File[] = [];
  for (const item of event.clipboardData?.items ?? []) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file !== null) files.push(file);
    }
  }
  if (files.length > 0) {
    event.preventDefault();
    void addImageFiles(files);
  }
});

root.addEventListener("change", (event) => {
  const target = event.target as HTMLInputElement;
  if (target.id === "file-input" && target.files !== null) {
    void addImageFiles(Array.from(target.files));
    target.value = "";
  } else if (target.id === "default-model-select") {
    if (target.value === "") localStorage.removeItem("tau.defaultModel");
    else localStorage.setItem("tau.defaultModel", target.value);
  } else if (target.id === "default-thinking-select") {
    if (target.value === "") localStorage.removeItem("tau.defaultThinking");
    else localStorage.setItem("tau.defaultThinking", target.value);
  }
});

root.addEventListener("focusout", (event) => {
  if ((event.target as HTMLElement).id === "rename-input") void commitRename();
});

root.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  if (target.id === "composer") {
    if (state.slashOpen) {
      const items = filteredCommands();
      if (items.length > 0) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const delta = event.key === "ArrowDown" ? 1 : -1;
          state.slashIndex = (Math.min(state.slashIndex, items.length - 1) + delta + items.length) % items.length;
          render();
          return;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          pickCommand(items[Math.min(state.slashIndex, items.length - 1)].name);
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        state.slashOpen = false;
        render();
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      const modifier = event.metaKey || event.ctrlKey;
      // On touch keyboards Return must always add a newline; the send button (or Ctrl/⌘+Enter on a hardware keyboard) sends.
      if (modifier || (!isTouch() && getSendKey() !== "meta")) {
        event.preventDefault();
        void sendPrompt();
      }
    }
  } else if (target.id === "rename-input") {
    if (event.key === "Enter") {
      event.preventDefault();
      void commitRename();
    } else if (event.key === "Escape") {
      state.renaming = null;
      render();
    }
  }
});

async function boot(): Promise<void> {
  applyTheme();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
  const location = readCache<{ tab?: string; sessionId?: string | null }>("tau.location");
  state.tab = location?.tab === "projects" ? "projects" : "casual";
  state.projects = readCache<Project[]>("tau.cache.projects") ?? [];
  state.sessions = readCache<SessionInfo[]>("tau.cache.sessions") ?? [];
  render();
  await Promise.all([refreshProjects(), refreshSessions()]);
  const savedId = location?.sessionId ?? null;
  if (savedId !== null && openSession(savedId) !== undefined) {
    await openChat(savedId);
  } else {
    if (savedId !== null) saveLocation();
    render();
  }
  connectSocket();
}

void boot();
