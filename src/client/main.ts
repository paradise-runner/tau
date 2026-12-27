import { isSvgPath, normalizeSvgPath, svgPathFromToolArgs } from "../svg.ts";
import { isUnread } from "../runState.ts";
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
  type PrDetail,
  type Project,
  type ReviewsConfig,
  type ReviewsSnapshot,
  type SessionInfo,
  type SettingsPage,
  type SkillDiagnostic,
  type SkillView,
  type WorktreeView,
} from "./state.ts";
import { chatHtml, filteredCommands, findAsk, liveProcessText, previewHtml, slashQuery, toolIcon } from "./views/chat.ts";
import { formatTokenRate, tokensPerSecond } from "./tokenRate.ts";
import { filesHtml, isFilesClosing, markFilesClosing, markFilesOpened } from "./views/files.ts";
import { casualTabHtml, pathSuggestHtml, projectsTabHtml, sessionsInScope } from "./views/list.ts";
import { isPickerClosing, markPickerClosing, markPickerOpened, pickerHtml } from "./views/picker.ts";
import { settingsHtml } from "./views/settings.ts";
import { reviewUnseenCount, reviewsViewHtml } from "./views/reviews.ts";

function resetLive(): void {
  state.live = { text: "", thinking: "", status: "", tool: "" };
  state.liveRate = null;
  state.liveChars = 0;
  state.liveStartedAt = 0;
}

function trackDelta(chars: number): void {
  if (chars <= 0) return;
  const now = performance.now();
  if (state.liveStartedAt === 0) state.liveStartedAt = now;
  state.liveChars += chars;
  state.liveRate = tokensPerSecond(state.liveChars, now - state.liveStartedAt);
}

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
  // Patch only the suggestion list; a full render would replace the focused input and drop the mobile keyboard.
  const box = document.getElementById("path-suggest");
  if (box !== null) {
    box.innerHTML = pathSuggestHtml();
    box.hidden = state.pathSuggestions.length === 0;
  }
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
  localStorage.removeItem(`tau.cache.costEstimated.${id}`);
  localStorage.removeItem(`tau.preview.${id}`);
  localStorage.removeItem(`tau.scroll.${id}`);
  const index = readCache<string[]>(MESSAGE_CACHE_INDEX) ?? [];
  writeCache(MESSAGE_CACHE_INDEX, index.filter((item) => item !== id));
}


interface SavedPreview {
  path: string;
  minimized: boolean;
  x: number | null;
  y: number | null;
}

interface SavedScroll {
  top: number;
  stick: boolean;
}

function savePreview(): void {
  const id = state.openSessionId;
  if (id === null) return;
  if (state.preview.path === null) {
    localStorage.removeItem(`tau.preview.${id}`);
  localStorage.removeItem(`tau.scroll.${id}`);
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

// iOS Safari leaves the layout viewport behind the keyboard; size the chat to the visual viewport so the composer stays above it.
function syncVisualViewport(): void {
  const viewport = window.visualViewport;
  if (viewport === null) return;
  document.documentElement.style.setProperty("--vvh", `${viewport.height}px`);
  document.documentElement.style.setProperty("--vvt", `${viewport.offsetTop}px`);
}
window.visualViewport?.addEventListener("resize", syncVisualViewport);
window.visualViewport?.addEventListener("scroll", syncVisualViewport);
syncVisualViewport();

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { ...(init?.body === undefined ? {} : { "content-type": "application/json" }), ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const error = new Error(typeof body["error"] === "string" ? body["error"] : `Request failed (${response.status})`);
    throw Object.assign(error, { status: response.status });
  }
  return body as T;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function saveLocation(): void {
  saveScrollNow();
  writeCache("tau.location", { tab: state.tab, sessionId: state.openSessionId });
}

function saveReviewsLocation(): void {
  writeCache("tau.reviewsLocation", { open: state.reviews.open, screen: state.reviews.screen });
}


function pickCommand(name: string): void {
  state.draft = `/${name} `;
  state.slashOpen = false;
  state.slashIndex = 0;
  if (state.openSessionId !== null) localStorage.setItem(`tau.draft.${state.openSessionId}`, state.draft);
  updateChat();
  const composer = document.getElementById("composer") as HTMLTextAreaElement | null;
  if (composer !== null) {
    if (composer.value !== state.draft) composer.value = state.draft;
    composer.focus();
    composer.setSelectionRange(composer.value.length, composer.value.length);
  }
}


async function submitAsk(ask: AskRequest, draft: Record<string, string[]>, customDraft: Record<string, string>): Promise<void> {
  const id = state.openSessionId;
  if (id === null) return;
  const lines = [`[ask_user:${ask.askId}]`];
  for (const question of ask.questions) {
    const custom = customDraft[question.id]?.trim() ?? "";
    const picked = draft[question.id] ?? [];
    const labels = question.options.filter((option) => picked.includes(option.value)).map((option) => option.label);
    const answer = custom !== "" ? custom : labels.join(", ");
    lines.push(`- ${question.question}: ${answer === "" ? "(unanswered)" : answer}`);
  }
  delete state.askDraft[ask.askId];
  delete state.askCustom[ask.askId];
  updateChat();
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

function sizeComposer(): void {
  const composer = document.getElementById("composer") as HTMLTextAreaElement | null;
  if (composer !== null) {
    composer.style.height = "auto";
    composer.style.height = `${Math.min(composer.scrollHeight, 140)}px`;
  }
}

function positionPreview(): void {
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
}

let lastTranscriptHtml = "";
let lastComposerChromeHtml = "";
let stickToBottom = true;
let jumpScrollActive = false;
let pendingScrollRestore: { id: string; top: number } | null = null;
let scrollSaveTimer: number | null = null;

function readSavedScroll(id: string): SavedScroll | null {
  const saved = readCache<Partial<SavedScroll>>(`tau.scroll.${id}`);
  if (saved === null || typeof saved.top !== "number" || !Number.isFinite(saved.top)) return null;
  return { top: Math.max(0, saved.top), stick: saved.stick !== false };
}

function saveScrollNow(): void {
  if (scrollSaveTimer !== null) {
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = null;
  }
  const transcript = document.getElementById("transcript");
  const id = transcript?.dataset["session"];
  if (transcript === null || id === undefined || id === "") return;
  writeCache(`tau.scroll.${id}`, { top: transcript.scrollTop, stick: stickToBottom } satisfies SavedScroll);
}

function scheduleScrollSave(): void {
  if (scrollSaveTimer !== null) return;
  scrollSaveTimer = window.setTimeout(() => {
    scrollSaveTimer = null;
    saveScrollNow();
  }, 150);
}

function composerChromeHtml(area: HTMLElement): string {
  return [...area.children]
    .filter((child) => !child.classList.contains("composer"))
    .map((child) => child.outerHTML)
    .join("");
}

function patchPreview(): void {
  const chat = root.querySelector<HTMLElement>(".chat");
  if (chat === null || chat.classList.contains("settings")) return;
  const current = chat.querySelector<HTMLElement>(".preview-float");
  const template = document.createElement("template");
  template.innerHTML = previewHtml();
  const next = template.content.querySelector<HTMLElement>(".preview-float");
  if (next === null) {
    current?.remove();
  } else if (current === null) {
    const area = chat.querySelector(".composer-area");
    const node = document.importNode(next, true);
    if (area !== null) chat.insertBefore(node, area);
    else chat.append(node);
  } else {
    current.replaceWith(document.importNode(next, true));
  }
  positionPreview();
  updateJumpButton();
}

/** Repaint the open chat in place so the composer textarea keeps focus while streaming updates arrive. */
function patchChat(): boolean {
  if (state.settingsOpen || state.openSessionId === null) return false;
  const live = root.querySelector<HTMLElement>(".chat");
  const liveTranscript = live?.querySelector<HTMLElement>("#transcript");
  if (live === null || liveTranscript == null || live.classList.contains("settings")) return false;
  if (liveTranscript.dataset["session"] !== state.openSessionId) return false;

  const template = document.createElement("template");
  template.innerHTML = chatHtml();
  const next = template.content.querySelector<HTMLElement>(".chat");
  const nextTranscript = next?.querySelector<HTMLElement>("#transcript");
  if (next === null || nextTranscript == null || nextTranscript.dataset["session"] !== state.openSessionId) return false;

  const banner = root.querySelector<HTMLElement>(".conn-banner");
  if (!state.connected && banner === null) root.insertAdjacentHTML("afterbegin", `<div class="conn-banner">Reconnecting…</div>`);
  else if (state.connected && banner !== null) banner.remove();

  const active = document.activeElement as HTMLElement | null;
  const liveHead = live.querySelector<HTMLElement>(".chat-head");
  const nextHead = next.querySelector<HTMLElement>(".chat-head");
  if (liveHead !== null && nextHead !== null && !liveHead.contains(active) && liveHead.outerHTML !== nextHead.outerHTML) {
    liveHead.replaceWith(document.importNode(nextHead, true));
  }

  const nextTranscriptHtml = nextTranscript.innerHTML;
  if (nextTranscriptHtml !== lastTranscriptHtml) {
    const scrollTop = liveTranscript.scrollTop;
    liveTranscript.innerHTML = nextTranscriptHtml;
    if (pendingScrollRestore !== null && pendingScrollRestore.id === state.openSessionId) {
      liveTranscript.scrollTop = pendingScrollRestore.top;
    } else {
      liveTranscript.scrollTop = stickToBottom ? liveTranscript.scrollHeight : scrollTop;
    }
    lastTranscriptHtml = nextTranscriptHtml;
  }

  const liveArea = live.querySelector<HTMLElement>(".composer-area");
  const nextArea = next.querySelector<HTMLElement>(".composer-area");
  const liveComposer = liveArea?.querySelector<HTMLElement>(".composer") ?? null;
  if (liveArea !== null && nextArea !== null && liveComposer !== null) {
    const liveTextarea = liveComposer.querySelector<HTMLTextAreaElement>("#composer");
    // Never overwrite while it owns the caret: iOS composition and in-flight keystrokes can differ from state.draft.
    if (liveTextarea !== null && active !== liveTextarea && liveTextarea.value !== state.draft) {
      liveTextarea.value = state.draft;
    }
    const liveStop = liveComposer.querySelector<HTMLElement>("[data-action='stop']");
    const nextStop = nextArea.querySelector<HTMLElement>(".composer [data-action='stop']");
    if (nextStop !== null && liveStop === null) {
      liveComposer.querySelector<HTMLElement>("[data-action='send']")?.before(document.importNode(nextStop, true));
    } else if (nextStop === null && liveStop !== null) {
      liveStop.remove();
    }
    const nextChrome = composerChromeHtml(nextArea);
    if (nextChrome !== lastComposerChromeHtml) {
      const nextChildren = [...nextArea.childNodes];
      const composerIndex = nextChildren.findIndex((node) => node instanceof Element && node.classList.contains("composer"));
      const before: Node[] = [];
      for (let i = 0; i < composerIndex; i++) before.push(document.importNode(nextChildren[i]!, true));
      const after: Node[] = [];
      for (let i = composerIndex + 1; i < nextChildren.length; i++) after.push(document.importNode(nextChildren[i]!, true));
      for (const child of [...liveArea.childNodes]) {
        if (child !== liveComposer) child.remove();
      }
      for (const node of before) liveArea.insertBefore(node, liveComposer);
      for (const node of after) liveArea.append(node);
      lastComposerChromeHtml = nextChrome;
    }
  }

  updateLiveDom();
  updateJumpButton();
  positionPreview();
  sizeComposer();
  return true;
}

/** Repaint the current screen; stays in-place on the chat screen to preserve typing. */
function updateChat(): void {
  if (!patchChat()) render();
}

let lastRenderedView = "";

function render(): void {
  const activeBefore = document.activeElement as HTMLElement | null;
  const activeId = activeBefore?.id ?? "";
  const selectionStart = activeBefore instanceof HTMLTextAreaElement || activeBefore instanceof HTMLInputElement ? activeBefore.selectionStart : null;
  const selectionEnd = activeBefore instanceof HTMLTextAreaElement || activeBefore instanceof HTMLInputElement ? activeBefore.selectionEnd : null;
  const chatOpen = state.openSessionId !== null;
  const reviewsKey = `reviews-${state.reviews.screen}:${state.reviews.open?.repoPath ?? ""}#${state.reviews.open?.number ?? ""}`;
  const viewKey = state.settingsOpen ? `settings:${state.settingsPage}` : chatOpen ? "chat" : state.tab === "reviews" ? reviewsKey : state.tab;
  const mainScrollTop = root.querySelector<HTMLElement>(".main")?.scrollTop ?? 0;
  const prevSettings = root.querySelector(".chat.settings") !== null;
  const sameSettingsPage = prevSettings && state.settingsOpen && viewKey === lastRenderedView;
  const settingsScrollTop = prevSettings ? root.querySelector<HTMLElement>(".chat.settings .transcript")?.scrollTop ?? 0 : 0;
  const transcriptBefore = document.getElementById("transcript");
  const sameChat = transcriptBefore !== null && chatOpen && !state.settingsOpen && transcriptBefore.dataset["session"] === state.openSessionId;
  const scrollTopBefore = transcriptBefore?.scrollTop ?? 0;
  const restoreTop =
    pendingScrollRestore !== null && pendingScrollRestore.id === state.openSessionId ? pendingScrollRestore.top : null;
  const followBottom = transcriptBefore === null || !sameChat || stickToBottom;

  const view = state.settingsOpen
    ? settingsHtml()
    : chatOpen
      ? chatHtml()
      : state.tab === "casual"
        ? casualTabHtml()
        : state.tab === "reviews"
          ? reviewsViewHtml()
          : projectsTabHtml();
  const banner = state.connected ? "" : `<div class="conn-banner">Reconnecting…</div>`;
  root.innerHTML = `${banner}<div class="shell ${state.settingsOpen ? "settings-open" : chatOpen ? "chat-open" : ""}">
    <nav class="rail">
      <button class="tab ${!state.settingsOpen && state.tab === "casual" ? "active" : ""}" data-action="tab" data-tab="casual">${icon("chat", "sm")}Casual</button>
      <button class="tab ${!state.settingsOpen && state.tab === "reviews" ? "active" : ""}" data-action="tab" data-tab="reviews">${icon("review", "sm")}Reviews${reviewUnseenCount() > 0 ? `<span class="tab-badge">${reviewUnseenCount()}</span>` : ""}</button>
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
        if (selectionStart !== null) next.setSelectionRange(selectionStart, selectionEnd ?? selectionStart);
      }
    }
  } else if (activeBefore?.classList.contains("ask-custom-input")) {
    const next = [...root.querySelectorAll<HTMLInputElement>(".ask-custom-input")].find(
      (input) => input.dataset["ask"] === activeBefore.dataset["ask"] && input.dataset["q"] === activeBefore.dataset["q"],
    );
    if (next !== undefined) {
      next.focus();
      if (selectionStart !== null) next.setSelectionRange(selectionStart, selectionEnd ?? selectionStart);
    }
  }
  const mainAfter = root.querySelector<HTMLElement>(".main");
  if (mainAfter !== null && viewKey === lastRenderedView && (viewKey === "casual" || viewKey === "projects" || viewKey.startsWith("reviews-"))) {
    mainAfter.scrollTop = mainScrollTop;
  }
  lastRenderedView = viewKey;
  if (sameSettingsPage) {
    const settingsTranscript = root.querySelector<HTMLElement>(".chat.settings .transcript");
    if (settingsTranscript !== null) settingsTranscript.scrollTop = settingsScrollTop;
  }
  if (chatOpen && !state.settingsOpen) {
    const transcriptAfter = document.getElementById("transcript");
    if (transcriptAfter !== null) {
      if (restoreTop !== null) transcriptAfter.scrollTop = restoreTop;
      else if (followBottom) transcriptAfter.scrollTop = transcriptAfter.scrollHeight;
      else if (sameChat) transcriptAfter.scrollTop = scrollTopBefore;
    }
    const transcript = document.getElementById("transcript");
    const area = document.querySelector<HTMLElement>(".composer-area");
    lastTranscriptHtml = transcript?.innerHTML ?? "";
    lastComposerChromeHtml = area === null ? "" : composerChromeHtml(area);
  }
  updateLiveDom();
  updateJumpButton();
  positionPreview();
  sizeComposer();
}

let pickerCloseTimer: number | null = null;
let filesCloseTimer: number | null = null;

function closeFiles(): void {
  if (!state.files.open || filesCloseTimer !== null || isFilesClosing()) return;
  const sheet = document.querySelector<HTMLElement>(".sheet");
  if (sheet === null || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    state.files.open = false;
    state.files.file = null;
    render();
    return;
  }
  markFilesClosing();
  sheet.classList.add("closing");
  document.querySelector(".sheet-backdrop")?.classList.add("closing");
  filesCloseTimer = window.setTimeout(() => {
    filesCloseTimer = null;
    state.files.open = false;
    state.files.file = null;
    render();
  }, 200);
}

function closePicker(): void {
  if (!state.picker.open || pickerCloseTimer !== null || isPickerClosing()) return;
  const sheet = document.querySelector<HTMLElement>(".sheet");
  if (sheet === null || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    state.picker.open = false;
    state.picker.search = "";
    render();
    return;
  }
  markPickerClosing();
  sheet.classList.add("closing");
  document.querySelector(".sheet-backdrop")?.classList.add("closing");
  pickerCloseTimer = window.setTimeout(() => {
    pickerCloseTimer = null;
    state.picker.open = false;
    state.picker.search = "";
    render();
  }, 200);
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
    updateChat();
  } catch {
    // Gateway or daemon briefly unavailable; cached lists and the next event cover it.
  }
}

function reviewsVisible(): boolean {
  return state.tab === "reviews" && !state.settingsOpen && state.openSessionId === null;
}

async function refreshReviews(): Promise<void> {
  try {
    const result = await api<{ snapshot: ReviewsSnapshot; config: ReviewsConfig }>("/api/reviews");
    state.reviews.snapshot = result.snapshot;
    state.reviews.config = result.config;
    state.reviews.refreshing = result.snapshot.refreshing;
    state.reviews.error = "";
    writeCache("tau.cache.reviews", result.snapshot);
  } catch (error) {
    state.reviews.error = errorMessage(error);
  }
  if (reviewsVisible() || state.settingsOpen) render();
}

async function refreshReviewsNow(): Promise<void> {
  try {
    const result = await api<{ snapshot: ReviewsSnapshot }>("/api/reviews/refresh", { method: "POST" });
    if (result.snapshot !== undefined) {
      state.reviews.snapshot = result.snapshot;
      state.reviews.refreshing = result.snapshot.refreshing;
    }
    state.reviews.error = "";
  } catch (error) {
    state.reviews.error = errorMessage(error);
  }
  if (reviewsVisible() || state.settingsOpen) render();
}

const REVIEW_STALE_MS = 5 * 60_000;

async function loadReviews(force = false): Promise<void> {
  await refreshReviews();
  const snapshot = state.reviews.snapshot;
  const stale = force || snapshot === null || snapshot.updatedAt === 0 || Date.now() - snapshot.updatedAt > REVIEW_STALE_MS;
  if (stale && snapshot?.refreshing !== true) await refreshReviewsNow();
}

async function refreshWorktrees(): Promise<void> {
  try {
    const result = await api<{ worktrees: WorktreeView[] }>("/api/reviews/worktrees");
    state.reviews.worktrees = result.worktrees;
    if (state.settingsOpen) render();
  } catch {
    // Worktree list is optional for settings; the PR detail still reports its own worktree.
  }
}

async function refreshPrDetail(silent = false): Promise<void> {
  const open = state.reviews.open;
  if (open === null) return;
  if (!silent) {
    state.reviews.detailLoading = true;
    if (reviewsVisible()) render();
  }
  try {
    const detail = await api<PrDetail>(`/api/reviews/pr?repoPath=${encodeURIComponent(open.repoPath)}&number=${open.number}`);
    const current = state.reviews.open;
    if (current === null || current.repoPath !== open.repoPath || current.number !== open.number) return;
    state.reviews.detail = detail;
    state.reviews.notice = "";
  } catch (error) {
    state.reviews.notice = errorMessage(error);
  }
  state.reviews.detailLoading = false;
  if (reviewsVisible()) render();
}

async function openPr(repoPath: string, number: number): Promise<void> {
  const update = (): void => {
    state.reviews.open = { repoPath, number };
    state.reviews.screen = "detail";
    state.reviews.detail = null;
    state.reviews.detailLoading = true;
    state.reviews.notice = "";
    saveReviewsLocation();
    render();
  };
  await withViewTransition("push", update);
  await refreshPrDetail(true);
  void refreshReviews();
  void refreshSessions();
}

async function startReviewFlow(action: "review" | "plan" | "apply" | "regenerate", repoPath: string, number: number): Promise<void> {
  const key = `${repoPath}#${number}`;
  state.reviews.notice = "";
  state.reviews.starting = { action, key };
  // Reviews, planning and addressing all run in the background; nothing opens chat.
  // Planning switches to the Plan screen so the toggle interface shows the run state.
  if (action === "plan" || action === "regenerate") {
    if (state.reviews.screen !== "plan") {
      withViewTransition("push", () => {
        state.reviews.screen = "plan";
        saveReviewsLocation();
        render();
      });
    } else if (reviewsVisible()) {
      render();
    }
  } else if (reviewsVisible()) {
    render();
  }
  try {
    await api<{ sessionId: string }>("/api/reviews/sessions", {
      method: "POST",
      body: JSON.stringify({ repoPath, number, action }),
    });
    await refreshSessions();
    await refreshPrDetail(true);
    await refreshReviews();
    if (reviewsVisible()) render();
  } catch (error) {
    // Re-sync first: an error like "No plan sections selected" often means the page was stale.
    await refreshPrDetail(true).catch(() => undefined);
    state.reviews.notice = errorMessage(error);
    await refreshReviews();
    if (reviewsVisible()) render();
  } finally {
    state.reviews.starting = null;
    if (reviewsVisible() && state.openSessionId === null) render();
  }
}

async function decidePr(action: "approve" | "merge", repoPath: string, number: number): Promise<void> {
  const pr = state.reviews.detail?.pr;
  if (pr === undefined) return;
  let method: string | undefined;
  if (action === "approve") {
    if (!confirm(`Approve ${pr.repoDisplay}#${number} "${pr.title}"?`)) return;
  } else {
    const methods = pr.mergeMethods !== undefined && pr.mergeMethods.length > 0 ? pr.mergeMethods : ["merge"];
    method = (document.getElementById("merge-method") as HTMLSelectElement | null)?.value ?? methods[0] ?? "merge";
    const label = method === "squash" ? "squash" : method === "rebase" ? "rebase" : "merge commit";
    if (!confirm(`Merge ${pr.repoDisplay}#${number} into ${pr.baseRefName} using ${label} (${pr.headSha.slice(0, 7)})?`)) return;
  }
  const key = `${repoPath}#${number}`;
  state.reviews.mutating = { action, key };
  state.reviews.notice = "";
  if (reviewsVisible()) render();
  try {
    await api(action === "approve" ? "/api/reviews/approve" : "/api/reviews/merge", {
      method: "POST",
      body: JSON.stringify(action === "approve"
        ? { repoPath, number, expectedHeadSha: pr.headSha }
        : { repoPath, number, expectedHeadSha: pr.headSha, method }),
    });
    await refreshPrDetail(true);
    state.reviews.notice = action === "approve" ? "Approved." : "Merged.";
    await refreshReviews();
    if (reviewsVisible()) render();
  } catch (error) {
    await refreshPrDetail(true).catch(() => undefined);
    state.reviews.notice = errorMessage(error);
    await refreshReviews();
    if (reviewsVisible()) render();
  } finally {
    state.reviews.mutating = null;
    if (reviewsVisible() && state.openSessionId === null) render();
  }
}

async function markRead(id: string, force = false): Promise<void> {
  const session = openSession(id);
  if (!force && (session === undefined || !isUnread(session))) return;
  if (session !== undefined) session.readAt = Date.now();
  await api(`/api/sessions/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ read: true }),
  }).catch(() => undefined);
}

async function refreshSettings(): Promise<void> {
  try {
    const result = await api<{ autoArchiveDays: number }>("/api/settings");
    state.autoArchiveDays = result.autoArchiveDays;
  } catch {
    // Keep the last known value; auto-archive defaults to off.
  }
}

async function refreshSkills(): Promise<void> {
  try {
    const result = await api<{ skills: SkillView[]; diagnostics: SkillDiagnostic[] }>("/api/skills");
    state.skills = { loaded: true, error: "", skills: result.skills, diagnostics: result.diagnostics };
  } catch (error) {
    state.skills = { ...state.skills, loaded: true, error: errorMessage(error) };
  }
  if (state.settingsOpen) render();
}

// iOS standalone PWAs resume a frozen page instead of reloading, so compare the
// built shell's timestamp and reload when the server has newer assets.
let shellVersion: string | null = null;

async function checkForUpdate(): Promise<void> {
  try {
    const { version } = await api<{ version: string }>("/api/version");
    if (shellVersion === null) shellVersion = version;
    else if (shellVersion !== version) location.reload();
  } catch {
    // Offline or server restarting; try again on next resume/pull.
  }
}

async function refreshCommands(id: string): Promise<void> {
  try {
    const result = await api<{ commands: CommandInfo[] }>(`/api/sessions/${encodeURIComponent(id)}/commands`);
    if (state.openSessionId !== id) return;
    state.commands = result.commands;
    state.commandsFor = id;
    if (state.slashOpen) updateChat();
  } catch {
    // Command list is optional; typing still sends raw text.
  }
}

let messagesRequestId = 0;

async function refreshMessages(): Promise<void> {
  const id = state.openSessionId;
  if (id === null) return;
  const requestId = ++messagesRequestId;
  try {
    const result = await api<MessagesResponse>(`/api/sessions/${encodeURIComponent(id)}/messages`);
    if (state.openSessionId !== id || requestId !== messagesRequestId) return;
    state.catchingUp = false;
    state.messages = result.messages;
    state.streaming = result.isStreaming;
    state.sessionCost = typeof result.cost === "number" ? result.cost : 0;
    state.sessionCostEstimated = result.costEstimated === true;
    state.contextUsage = result.context ?? null;
    cacheMessages(id, result.messages);
    writeCache(`tau.cache.cost.${id}`, state.sessionCost);
    writeCache(`tau.cache.costEstimated.${id}`, state.sessionCostEstimated);
    const last = result.messages[result.messages.length - 1];
    if (result.isStreaming && last?.role === "assistant" && last.stopReason !== "toolUse") {
      state.live.text = blocksText(last.blocks);
      state.live.thinking = last.blocks
        .filter((block): block is { type: "thinking"; text: string } => block.type === "thinking")
        .map((block) => block.text)
        .join("\n");
      state.messages = result.messages.slice(0, -1);
    }
    if (result.isStreaming) state.live.status = "Working";
    else resetLive();
    updateChat();
  } catch (error) {
    if (state.openSessionId === id && requestId === messagesRequestId) state.catchingUp = false;
    state.notice = errorMessage(error);
    updateChat();
  }
}

function updateJumpButton(): void {
  const transcript = document.getElementById("transcript");
  const button = document.getElementById("jump-btn") as HTMLElement | null;
  if (transcript === null || button === null) return;
  button.hidden = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <= 240;
}

let liveFrame: number | null = null;

function scheduleLiveDom(): void {
  if (liveFrame !== null) return;
  liveFrame = window.requestAnimationFrame(() => {
    liveFrame = null;
    updateLiveDom();
  });
}

/** Update the streaming bubble in place; called per delta so the transcript DOM is not rebuilt. */
function updateLiveDom(): void {
  const slot = document.getElementById("live-slot");
  if (slot === null) return;
  const retrying = state.live.status.startsWith("Retrying");
  const showActivity = state.streaming && (state.live.thinking !== "" || state.live.tool !== "");
  const showProcess = state.streaming && (retrying || showActivity);
  const showText = state.streaming && state.live.text !== "";
  const show = state.streaming && (retrying || showActivity || showText);
  const standalone = document.getElementById("live-msg");
  if (standalone !== null) standalone.hidden = !show;
  const transcript = document.getElementById("transcript");
  const status = document.getElementById("live-status");
  if (status !== null) {
    const statusText = retrying ? state.live.status : "";
    if (status.textContent !== statusText) status.textContent = statusText;
    status.hidden = statusText === "";
  }
  const activityRow = document.getElementById("live-activity-row");
  if (activityRow !== null) activityRow.hidden = !(showActivity || showProcess);
  const activity = document.getElementById("live-activity");
  if (activity !== null) {
    const key = `${state.live.thinking === "" ? "" : "t"}|${state.live.tool}`;
    if (activity.dataset["key"] !== key) {
      activity.dataset["key"] = key;
      activity.innerHTML = [
        state.live.thinking === "" ? "" : `<span class="sq think live" title="Thinking" aria-label="Thinking">${icon("bulb", "xs")}</span>`,
        state.live.tool === "" ? "" : `<span class="sq live" title="${esc(state.live.tool)}" aria-label="${esc(state.live.tool)}">${icon(toolIcon(state.live.tool), "xs")}</span>`,
      ].join("");
    }
    activity.hidden = !showActivity || activity.innerHTML === "";
  }
  const processText = liveProcessText();
  const process = document.getElementById("live-process");
  if (process !== null) {
    const processBody = document.getElementById("live-process-text");
    if (processBody !== null && processBody.textContent !== processText) processBody.textContent = processText;
    process.hidden = !state.liveOpen || !showProcess || processText === "";
  }
  const toggle = document.getElementById("live-toggle");
  if (toggle !== null) {
    toggle.hidden = !showProcess;
    const open = state.liveOpen && showProcess;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Hide active process" : "Show active process");
    if (toggle.dataset["open"] !== String(open)) {
      toggle.dataset["open"] = String(open);
      toggle.innerHTML = icon(open ? "chevronDown" : "chevronRight", "xs");
    }
  }
  const text = document.getElementById("live-text");
  if (text !== null) {
    text.hidden = !showText;
    if (state.live.text !== "" && text.textContent !== state.live.text) text.textContent = state.live.text;
  }
  const rate = document.getElementById("live-rate");
  if (rate !== null) {
    const label = state.streaming ? formatTokenRate(state.liveRate) : "";
    if (rate.textContent !== label) rate.textContent = label;
    rate.hidden = label === "";
  }
  const processVisible = state.liveOpen && showProcess && processText !== "";
  slot.hidden = attachChips(slot)
    ? !(processVisible || (showText && text !== null && !text.hidden))
    : !(showActivity || processVisible || (showText && text !== null && !text.hidden));
  if (stickToBottom && transcript !== null) transcript.scrollTop = transcript.scrollHeight;
}

function attachChips(slot: HTMLElement): boolean {
  const activity = document.getElementById("live-activity");
  return activity !== null && !slot.contains(activity);
}

async function refreshChatState(): Promise<void> {
  const id = state.openSessionId;
  if (id === null) return;
  try {
    const result = await api<ChatState>(`/api/sessions/${encodeURIComponent(id)}/state`);
    if (state.openSessionId !== id) return;
    state.chatState = result;
    updateChat();
  } catch {
    // State stays at its previous value; the picker can retry.
  }
}

let vtId = 0;

function withViewTransition(kind: "push" | "pop" | "fade" | "theme", update: () => void): Promise<void> {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || typeof document.startViewTransition !== "function") {
    update();
    return Promise.resolve();
  }
  const id = ++vtId;
  document.documentElement.dataset["vt"] = kind;
  const transition = document.startViewTransition(update);
  const clear = (): void => {
    if (vtId === id) delete document.documentElement.dataset["vt"];
  };
  transition.finished.then(clear, clear);
  return transition.updateCallbackDone.then(() => undefined);
}

async function openChat(id: string, animate = true): Promise<void> {
  const savedScroll = readSavedScroll(id);
  const update = (): void => {
    state.openSessionId = id;
    state.catchingUp = true;
    state.selecting = null;
    stickToBottom = savedScroll === null || savedScroll.stick;
    pendingScrollRestore = savedScroll !== null && !savedScroll.stick ? { id, top: savedScroll.top } : null;
    saveLocation();
    state.messages = readCache<Message[]>(`tau.cache.messages.${id}`) ?? [];
    state.streaming = false;
    state.sessionCost = readCache<number>(`tau.cache.cost.${id}`) ?? 0;
    state.sessionCostEstimated = readCache<boolean>(`tau.cache.costEstimated.${id}`) ?? true;
    state.contextUsage = null;
    resetLive();
    state.liveOpen = false;
    state.notice = "";
    state.renaming = null;
    state.queue = { steering: [], followUp: [] };
    state.attachments = [];
    state.sendMode = "followUp";
    state.slashOpen = false;
    state.slashIndex = 0;
    state.lightbox = null;
    state.askDraft = {};
    state.askCustom = {};
    state.commands = state.commandsFor === id ? state.commands : [];
    state.draft = localStorage.getItem(`tau.draft.${id}`) ?? "";
    state.chatState = { model: null, thinkingLevel: "", thinkingLevels: [] };
    state.picker = { open: false, search: "", models: state.picker.models, loaded: state.picker.loaded, error: "" };
    state.files = { open: false, path: "", entries: [], file: null, error: "" };
    const savedPreview = readCache<Partial<SavedPreview>>(`tau.preview.${id}`);
    const openedSession = openSession(id);
    const savedProject = state.projects.find((project) => project.id === openedSession?.projectId);
    const savedRoot = savedProject?.path ?? (openedSession?.kind === "review" ? openedSession.review?.worktreePath : undefined);
    const restoredPath = savedPreview !== null && typeof savedPreview.path === "string"
      ? normalizeSvgPath(savedPreview.path, savedRoot)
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
  };
  if (animate) await withViewTransition("push", update);
  else update();
  void markRead(id);
  await Promise.all([refreshMessages(), refreshChatState(), refreshCommands(id)]);
  if (state.openSessionId === id && pendingScrollRestore !== null && pendingScrollRestore.id === id) {
    const transcript = document.getElementById("transcript");
    if (transcript !== null) {
      transcript.scrollTop = pendingScrollRestore.top;
      stickToBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <= 4;
      updateJumpButton();
    }
    pendingScrollRestore = null;
  }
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
  updateChat();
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
  const composer = document.getElementById("composer") as HTMLTextAreaElement | null;
  if (composer !== null && composer.value !== "") composer.value = "";
  stickToBottom = true;
  updateChat();
  try {
    await api(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text, images, mode: state.sendMode }),
    });
    void refreshSessions();
  } catch (error) {
    state.notice = errorMessage(error);
    state.streaming = false;
    updateChat();
  }
}

interface FilesScope {
  kind: "project" | "review";
  url(kind: "files" | "file", path: string): string;
  root?: string;
}

function filesScopeFor(session: SessionInfo | undefined): FilesScope | undefined {
  if (session === undefined) return undefined;
  if (session.kind === "project" && session.projectId != null) {
    const id = encodeURIComponent(session.projectId);
    return { kind: "project", url: (kind, path) => `/api/projects/${id}/${kind}?path=${encodeURIComponent(path)}` };
  }
  if (session.kind === "review" && session.review !== undefined) {
    const base = `repoPath=${encodeURIComponent(session.review.repoPath)}&number=${session.review.number}`;
    return {
      kind: "review",
      url: (kind, path) => `/api/reviews/worktree/${kind}?${base}&path=${encodeURIComponent(path)}`,
      root: session.review.worktreePath,
    };
  }
  return undefined;
}

async function loadDir(path: string): Promise<void> {
  const session = openSession(state.openSessionId);
  const scope = filesScopeFor(session);
  if (scope === undefined) return;
  try {
    const result = await api<{ entries: FileEntry[] }>(scope.url("files", path));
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
  const scope = filesScopeFor(session);
  if (scope === undefined) return;
  try {
    const result = await api<{ content: string; truncated: boolean; binary: boolean }>(scope.url("file", path));
    state.files.file = { path, ...result, dirty: false };
    state.files.error = "";
  } catch (error) {
    state.files.error = errorMessage(error);
  }
  render();
}

async function saveFile(): Promise<void> {
  const session = openSession(state.openSessionId);
  const scope = filesScopeFor(session);
  const file = state.files.file;
  if (scope === undefined || file === null) return;
  try {
    await api(scope.url("file", file.path), {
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
  const scope = filesScopeFor(session);
  const file = state.files.file;
  if (scope === undefined || file === null || file.dirty || !isSvgPath(file.path)) return;
  try {
    const result = await api<{ content: string; truncated: boolean; binary: boolean }>(scope.url("file", file.path));
    const current = state.files.file;
    if (current === null || current.path !== file.path || current.dirty) return;
    if (result.content === current.content && result.truncated === current.truncated && result.binary === current.binary) return;
    state.files.file = { ...current, ...result };
    const preview = root.querySelector<HTMLImageElement>(".svg-preview img");
    if (preview !== null) preview.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.content)}`;
    const editor = root.querySelector<HTMLTextAreaElement>("#file-editor");
    if (editor !== null && document.activeElement !== editor) editor.value = result.content;
  } catch {
    // File may be mid-write; keep the last good preview.
  }
}

function openProjectPath(): string | undefined {
  const session = openSession(state.openSessionId);
  if (session?.kind === "review" && session.review !== undefined) return session.review.worktreePath;
  return state.projects.find((project) => project.id === session?.projectId)?.path;
}

async function refreshPreview(): Promise<void> {
  const preview = state.preview;
  const session = openSession(state.openSessionId);
  const scope = filesScopeFor(session);
  if (preview.path === null || scope === undefined) return;
  try {
    const result = await api<{ content: string; truncated: boolean; binary: boolean }>(scope.url("file", preview.path));
    if (state.preview.path !== preview.path) return;
    const nextContent = result.binary ? "" : result.content;
    const nextError = result.binary ? "Binary file — not shown." : "";
    // A write can briefly truncate the file; keep the last rendered SVG instead of flashing empty.
    if (!result.binary && nextContent === "" && state.preview.content !== "") return;
    if (state.preview.content === nextContent && state.preview.error === nextError) return;
    state.preview.content = nextContent;
    state.preview.error = nextError;
    patchPreview();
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
  if (message["type"] === "reviews_changed") {
    void refreshReviews().then(() => {
      if (state.tab === "reviews" && state.openSessionId === null && !state.settingsOpen && state.reviews.open !== null) {
        void refreshPrDetail(true);
      }
    });
    if (state.settingsOpen) void refreshWorktrees();
    return;
  }
  if (message["type"] !== "session_event" || message["sessionId"] !== state.openSessionId) return;
  const event = message["event"] as Record<string, unknown>;
  switch (event["type"]) {
    case "agent_start":
      state.streaming = true;
      resetLive();
      state.live.status = "Working";
      state.liveOpen = false;
      state.notice = "";
      updateChat();
      break;
    case "message_start": {
      const started = event["message"] as Record<string, unknown> | undefined;
      if (started?.["role"] === "assistant") {
        state.liveRate = null;
        state.liveChars = 0;
        state.liveStartedAt = 0;
        scheduleLiveDom();
      }
      break;
    }
    case "message_update": {
      const update = event["assistantMessageEvent"] as Record<string, unknown> | undefined;
      const delta = typeof update?.["delta"] === "string" ? update["delta"] : null;
      if (update?.["type"] === "text_delta" && delta !== null) {
        state.live.text += delta;
      } else if (update?.["type"] === "thinking_delta" && delta !== null) {
        state.live.thinking += delta;
      }
      if (delta !== null) {
        trackDelta(delta.length);
        scheduleLiveDom();
      }
      break;
    }
    case "tool_execution_start": {
      state.live.tool = String(event["toolName"] ?? "tool");
      state.live.status = `Running ${state.live.tool}`;
      scheduleLiveDom();
      const projectPath = openProjectPath();
      const svgPath = projectPath === undefined ? null : svgPathFromToolArgs(event["args"], projectPath);
      if (svgPath !== null) {
        if (state.preview.path !== svgPath) {
          state.preview = { path: svgPath, content: "", minimized: false, error: "", x: state.preview.x, y: state.preview.y };
        }
        savePreview();
        updateChat();
        patchPreview();
        void refreshPreview();
      }
      break;
    }
    case "tool_execution_end":
      state.live.tool = "";
      state.live.status = "Thinking";
      scheduleLiveDom();
      void refreshMessages();
      void refreshOpenSvg();
      void refreshPreview();
      break;
    case "message_end": {
      const finished = event["message"] as Record<string, unknown> | undefined;
      if (finished?.["role"] === "assistant") {
        state.live.text = "";
        state.live.thinking = "";
        state.live.tool = "";
        state.liveRate = null;
        state.liveChars = 0;
        state.liveStartedAt = 0;
      }
      void refreshMessages();
      break;
    }
    case "queue_update":
      state.queue = {
        steering: Array.isArray(event["steering"]) ? event["steering"].map(String) : [],
        followUp: Array.isArray(event["followUp"]) ? event["followUp"].map(String) : [],
      };
      updateChat();
      break;
    case "agent_settled":
      state.streaming = false;
      resetLive();
      state.queue = { steering: [], followUp: [] };
      if (state.openSessionId !== null) {
        if (document.visibilityState === "visible") void markRead(state.openSessionId, true);
        void refreshCommands(state.openSessionId);
      }
      void refreshMessages();
      void refreshOpenSvg();
      void refreshPreview();
      updateChat();
      break;
    case "auto_retry_start":
      state.live.status = `Retrying (${String(event["attempt"])}/${String(event["maxAttempts"])})`;
      scheduleLiveDom();
      break;
    case "thinking_level_changed":
      state.chatState = { ...state.chatState, thinkingLevel: String(event["level"]) };
      updateChat();
      break;
    case "tau_notice":
      state.notice = String(event["message"] ?? "Unknown error");
      state.streaming = false;
      resetLive();
      if (state.openSessionId !== null && document.visibilityState === "visible") void markRead(state.openSessionId, true);
      void refreshMessages();
      updateChat();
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
    // Events missed while the socket was frozen (e.g. iOS background) are not replayed.
    void refreshReviews().then(() => {
      if (state.reviews.open !== null) void refreshPrDetail(true);
    });
    if (wasDisconnected && state.settingsOpen) void refreshWorktrees();
    if (state.openSessionId !== null) void refreshMessages();
    if (wasDisconnected) updateChat();
  };
  current.onmessage = (event) => handleSocketMessage(String(event.data));
  current.onerror = () => current.close();
  current.onclose = () => {
    if (socket !== current) return;
    socket = null;
    if (state.connected) {
      state.connected = false;
      updateChat();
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
  if (state.openSessionId !== null && !state.catchingUp) {
    state.catchingUp = true;
    updateChat();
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
  if (document.visibilityState !== "visible") return;
  reconnectNow();
  if (state.openSessionId !== null) void markRead(state.openSessionId, true);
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
    const rawTab = target.dataset["tab"];
    const next = rawTab === "projects" ? "projects" : rawTab === "reviews" ? "reviews" : "casual";
    const leaving = state.openSessionId !== null || state.settingsOpen;
    const update = (): void => {
      state.tab = next;
      state.settingsOpen = false;
      state.openSessionId = null;
      state.selecting = null;
      state.files.open = false;
      saveLocation();
      render();
    };
    if (leaving || next !== state.tab) withViewTransition(leaving ? "pop" : "fade", update);
    else update();
    if (next === "reviews") {
      void loadReviews();
      if (state.reviews.open !== null) {
        void refreshPrDetail(true);
        void refreshSessions();
      }
    }
  } else if (action === "open-pr") {
    void openPr(target.dataset["repo"] ?? "", Number(target.dataset["number"] ?? "0"));
  } else if (action === "back-reviews") {
    if (state.reviews.screen === "plan") {
      withViewTransition("pop", () => {
        state.reviews.screen = "detail";
        render();
      });
    } else {
      withViewTransition("pop", () => {
        state.reviews.screen = "list";
        state.reviews.open = null;
        state.reviews.detail = null;
        saveReviewsLocation();
        render();
      });
      void refreshReviews();
    }
  } else if (action === "open-plan") {
    withViewTransition("push", () => {
      state.reviews.screen = "plan";
      saveReviewsLocation();
      render();
    });
  } else if (action === "back-plan") {
    state.reviews.notice = "";
    withViewTransition("pop", () => {
      state.reviews.screen = "detail";
      saveReviewsLocation();
      render();
    });
    void refreshPrDetail(true);
  } else if (action === "toggle-others") {
    state.reviews.othersOpen = !state.reviews.othersOpen;
    render();
  } else if (action === "refresh-reviews") {
    void loadReviews(true);
  } else if (action === "start-review" || action === "start-plan" || action === "start-regenerate") {
    const repo = target.dataset["repo"] ?? state.reviews.open?.repoPath ?? "";
    const number = Number(target.dataset["number"] ?? state.reviews.open?.number ?? "0");
    const mode = action === "start-review" ? "review" : action === "start-plan" ? "plan" : "regenerate";
    void startReviewFlow(mode, repo, number);
  } else if (action === "approve-pr" || action === "merge-pr") {
    const repo = target.dataset["repo"] ?? state.reviews.open?.repoPath ?? "";
    const number = Number(target.dataset["number"] ?? state.reviews.open?.number ?? "0");
    void decidePr(action === "approve-pr" ? "approve" : "merge", repo, number);
  } else if (action === "apply-plan") {
    const open = state.reviews.open;
    if (open !== null) void startReviewFlow("apply", open.repoPath, open.number);
  } else if (action === "toggle-plan-section") {
    const detail = state.reviews.detail;
    const open = state.reviews.open;
    if (detail === null || open === null || detail.plan === undefined) return;
    const id = target.dataset["id"] ?? "";
    const selected = detail.plan.sections
      .filter((section) => section.status === "pending")
      .filter((section) => (section.id === id ? !section.selected : section.selected))
      .map((section) => section.id);
    void api<{ plan: NonNullable<PrDetail["plan"]> }>("/api/reviews/plan", {
      method: "PATCH",
      body: JSON.stringify({ repoPath: open.repoPath, number: open.number, selected }),
    })
      .then((result) => {
        state.reviews.notice = "";
        if (state.reviews.detail !== null) state.reviews.detail = { ...state.reviews.detail, plan: result.plan };
        if (reviewsVisible()) render();
      })
      .catch((error: unknown) => {
        state.reviews.notice = errorMessage(error);
        if (reviewsVisible()) render();
      });
  } else if (action === "discard-worktree") {
    const repo = target.dataset["repo"] ?? "";
    const number = Number(target.dataset["number"] ?? "0");
    if (!confirm("Discard this worktree and any uncommitted or unpushed changes?")) return;
    void api("/api/reviews/worktrees/discard", { method: "POST", body: JSON.stringify({ repoPath: repo, number }) })
      .then(async () => {
        await refreshPrDetail(true);
        if (state.settingsOpen) await refreshWorktrees();
      })
      .catch((error: unknown) => {
        state.reviews.notice = errorMessage(error);
        if (reviewsVisible()) render();
      });
  } else if (action === "add-review-root" || action === "remove-review-root" || action === "save-forge-token") {
    const currentRoots = state.reviews.config?.roots ?? [];
    const patch: Record<string, unknown> = {};
    if (action === "add-review-root") {
      const input = document.getElementById("review-root-input") as HTMLInputElement | null;
      const value = input?.value.trim() ?? "";
      if (value === "") return;
      patch["roots"] = [...currentRoots, value];
    } else if (action === "remove-review-root") {
      const root = target.dataset["root"] ?? "";
      const next = currentRoots.filter((item) => item !== root);
      patch["roots"] = next.length === 0 ? ["~/git"] : next;
    } else {
      const host = (document.getElementById("forge-host-input") as HTMLInputElement | null)?.value.trim() ?? "";
      const token = (document.getElementById("forge-token-input") as HTMLInputElement | null)?.value.trim() ?? "";
      if (host === "") return;
      patch["token"] = { host, token };
    }
    void api<{ config: ReviewsConfig }>("/api/reviews/config", { method: "PATCH", body: JSON.stringify(patch) })
      .then(async (result) => {
        state.reviews.config = result.config;
        await loadReviews(false);
        if (state.settingsOpen) render();
      })
      .catch((error: unknown) => {
        state.reviews.error = errorMessage(error);
        render();
      });
  } else if (action === "cleanup-worktrees") {
    void api<{ removed: string[]; kept: string[] }>("/api/reviews/worktrees/cleanup", { method: "POST" })
      .then(async () => {
        await refreshWorktrees();
        await refreshPrDetail(true);
      })
      .catch((error: unknown) => {
        state.reviews.notice = errorMessage(error);
        render();
      });
  } else if (action === "open-session") {
    void openChat(id);
  } else if (action === "start-select") {
    const scope = target.dataset["scope"] ?? "casual";
    if (scope !== "casual" && state.collapsed[scope] === true) {
      state.collapsed[scope] = false;
      localStorage.setItem("tau.collapsed", JSON.stringify(state.collapsed));
    }
    state.selecting = { scope, ids: [] };
    render();
  } else if (action === "toggle-select") {
    if (state.selecting === null) return;
    const ids = state.selecting.ids;
    state.selecting = {
      scope: state.selecting.scope,
      ids: ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id],
    };
    render();
  } else if (action === "select-all") {
    if (state.selecting === null) return;
    const scope = target.dataset["scope"] ?? state.selecting.scope;
    const visibleIds = sessionsInScope(scope).map((session) => session.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((item) => state.selecting?.ids.includes(item) === true);
    state.selecting = { scope, ids: allSelected ? [] : visibleIds };
    render();
  } else if (action === "cancel-select") {
    state.selecting = null;
    render();
  } else if (action === "bulk-archive" || action === "bulk-delete") {
    if (state.selecting === null) return;
    const ids = state.selecting.ids;
    if (ids.length === 0) return;
    if (action === "bulk-delete" && !confirm(`Delete ${ids.length} session${ids.length === 1 ? "" : "s"}?`)) return;
    const request = (sessionId: string): Promise<unknown> =>
      action === "bulk-archive"
        ? api(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: "PATCH", body: JSON.stringify({ archived: true }) })
        : api(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
    void Promise.all(ids.map(request))
      .then(async () => {
        if (action === "bulk-delete") ids.forEach(dropCachedMessages);
        state.selecting = null;
        await refreshSessions();
        render();
      })
      .catch((error: unknown) => {
        state.notice = errorMessage(error);
        render();
      });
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
  } else if (action === "restore-session") {
    void api(`/api/sessions/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ archived: false }) })
      .then(async () => {
        await refreshSessions();
        render();
      })
      .catch((error: unknown) => {
        state.notice = errorMessage(error);
        render();
      });
  } else if (action === "archive-old") {
    void api("/api/sessions/archive", { method: "POST", body: JSON.stringify({ olderThanDays: 30 }) })
      .then(async () => {
        await refreshSessions();
        render();
      })
      .catch((error: unknown) => {
        state.notice = errorMessage(error);
        render();
      });
  } else if (action === "add-project") {
    state.addingProject = true;
    state.projectError = "";
    state.projectMissing = false;
    state.pathSuggestions = [];
    render();
    document.getElementById("project-path")?.focus();
    void loadPathSuggestions();
  } else if (action === "create-project") {
    submitProject(true);
  } else if (action === "pick-path") {
    const path = target.dataset["path"] ?? "";
    state.projectPath = path.endsWith("/") ? path : `${path}/`;
    const input = document.getElementById("project-path") as HTMLInputElement | null;
    if (input !== null) input.value = state.projectPath;
    void loadPathSuggestions();
    input?.focus();
  } else if (action === "back") {
    withViewTransition("pop", () => {
      state.openSessionId = null;
      state.files.open = false;
      saveLocation();
      render();
    });
    void refreshSessions();
    if (state.tab === "reviews" && state.reviews.open !== null) {
      void refreshPrDetail(true);
      void refreshReviews();
    }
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
    if (filesCloseTimer !== null) {
      clearTimeout(filesCloseTimer);
      filesCloseTimer = null;
    }
    state.files.open = true;
    state.files.error = "";
    markFilesOpened();
    void loadDir("");
  } else if (action === "reveal-preview-file") {
    const path = state.preview.path;
    if (path !== null) {
      if (filesCloseTimer !== null) {
        clearTimeout(filesCloseTimer);
        filesCloseTimer = null;
      }
      state.files.open = true;
      state.files.error = "";
      state.files.file = null;
      markFilesOpened();
      const slash = path.lastIndexOf("/");
      void loadDir(slash === -1 ? "" : path.slice(0, slash));
    }
  } else if (action === "close-files") {
    closeFiles();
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
    patchPreview();
  } else if (action === "close-preview") {
    state.preview = { path: null, content: "", minimized: false, error: "", x: null, y: null };
    savePreview();
    patchPreview();
  } else if (action === "save-file") {
    void saveFile();
  } else if (action === "open-picker") {
    if (pickerCloseTimer !== null) {
      clearTimeout(pickerCloseTimer);
      pickerCloseTimer = null;
    }
    state.picker.open = true;
    state.picker.error = "";
    markPickerOpened();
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
    closePicker();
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
    const raw = target.dataset["indices"] ?? target.dataset["index"] ?? "-1";
    const text = raw
      .split(",")
      .map((value) => state.messages[Number(value)])
      .filter((message): message is Message => message !== undefined)
      .map((message) => blocksText(message.blocks))
      .filter((value) => value !== "")
      .join("\n\n");
    if (text !== "") {
      const original = target.textContent ?? "Copy";
      void navigator.clipboard.writeText(text).then(() => {
        target.textContent = "Copied";
        setTimeout(() => {
          target.textContent = original;
        }, 900);
      });
    }
  } else if (action === "toggle-live") {
    event.preventDefault();
    state.liveOpen = !state.liveOpen;
    updateLiveDom();
  } else if (action === "jump-bottom") {
    const transcript = document.getElementById("transcript");
    stickToBottom = true;
    jumpScrollActive = true;
    window.setTimeout(() => {
      jumpScrollActive = false;
      saveScrollNow();
    }, 450);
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
    updateChat();
  } else if (action === "send-mode") {
    state.sendMode = target.dataset["mode"] === "steer" ? "steer" : "followUp";
    updateChat();
  } else if (action === "remove-queued") {
    const sessionId = state.openSessionId;
    const kind = target.dataset["kind"] === "steer" ? "steer" : "followUp";
    const index = Number(target.dataset["index"] ?? "-1");
    if (sessionId !== null && index >= 0) {
      void api<{ steering?: string[]; followUp?: string[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/queue/remove`, {
        method: "POST",
        body: JSON.stringify({ kind, index }),
      })
        .then((result) => {
          if (state.openSessionId !== sessionId) return;
          if (Array.isArray(result.steering) && Array.isArray(result.followUp)) {
            state.queue = { steering: result.steering.map(String), followUp: result.followUp.map(String) };
            updateChat();
          }
        })
        .catch((error: unknown) => {
          state.notice = errorMessage(error);
          updateChat();
        });
    }
  } else if (action === "set-theme") {
    const choice = target.dataset["themeChoice"];
    if (choice === "light" || choice === "dark" || choice === "system") {
      localStorage.setItem("tau.theme", choice);
      withViewTransition("theme", () => {
        applyTheme();
        render();
      });
    }
  } else if (action === "set-theme-color") {
    const value = target.dataset["value"];
    if (THEME_COLORS.some((color) => color.id === value)) {
      localStorage.setItem("tau.themeColor", value!);
      withViewTransition("theme", () => {
        applyTheme();
        render();
      });
    }
  } else if (action === "open-settings") {
    const update = (): void => {
      state.settingsOpen = true;
      state.settingsPage = "index";
      render();
    };
    if (state.settingsOpen) update();
    else withViewTransition("push", update);
    void loadReviews();
    void refreshWorktrees();
    void refreshSkills();
    if (!state.picker.loaded) {
      void api<{ models: ModelInfo[] }>("/api/models")
        .then((result) => {
          state.picker.models = result.models;
          state.picker.loaded = true;
          render();
        })
        .catch(() => undefined);
    }
  } else if (action === "settings-page") {
    const page = target.dataset["page"];
    const pages: SettingsPage[] = ["appearance", "chat", "models", "projects", "reviews", "sessions"];
    if (pages.includes(page as SettingsPage)) {
      withViewTransition("push", () => {
        state.settingsPage = page as SettingsPage;
        render();
      });
    }
  } else if (action === "settings-back") {
    withViewTransition("pop", () => {
      state.settingsPage = "index";
      render();
    });
  } else if (action === "project-skills") {
    if (state.projectSkills.projectId === id) {
      state.projectSkills = { projectId: null, loading: false, error: "", skills: [], diagnostics: [] };
      render();
      return;
    }
    state.projectSkills = { projectId: id, loading: true, error: "", skills: [], diagnostics: [] };
    render();
    void api<{ skills: SkillView[]; diagnostics: SkillDiagnostic[] }>(`/api/skills?projectId=${encodeURIComponent(id)}`)
      .then((result) => {
        if (state.projectSkills.projectId !== id) return;
        state.projectSkills = { projectId: id, loading: false, error: "", skills: result.skills, diagnostics: result.diagnostics };
        render();
      })
      .catch((error: unknown) => {
        if (state.projectSkills.projectId !== id) return;
        state.projectSkills = { projectId: id, loading: false, error: errorMessage(error), skills: [], diagnostics: [] };
        render();
      });
  } else if (action === "toggle-project-skill") {
    const projectId = target.dataset["project"] ?? "";
    const skill = target.dataset["skill"] ?? "";
    const project = state.projects.find((item) => item.id === projectId);
    if (project === undefined || skill === "") return;
    const current = project.disabledSkills ?? [];
    const disabled = current.includes(skill) ? current.filter((name) => name !== skill) : [...current, skill];
    void api<{ project: Project }>(`/api/projects/${encodeURIComponent(projectId)}/skills`, {
      method: "PATCH",
      body: JSON.stringify({ disabled }),
    })
      .then((result) => {
        state.projects = state.projects.map((item) => (item.id === projectId ? result.project : item));
        writeCache("tau.cache.projects", state.projects);
        state.projectSkills.error = "";
        render();
      })
      .catch((error: unknown) => {
        state.projectSkills.error = errorMessage(error);
        render();
      });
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
      const customDraft = { ...(state.askCustom[askId] ?? {}) };
      delete customDraft[questionId];
      state.askCustom = { ...state.askCustom, [askId]: customDraft };
      const picked = draft[questionId] ?? [];
      if (question.multiple) {
        draft[questionId] = picked.includes(value) ? picked.filter((item) => item !== value) : [...picked, value];
        state.askDraft = { ...state.askDraft, [askId]: draft };
        render();
      } else {
        draft[questionId] = [value];
        state.askDraft = { ...state.askDraft, [askId]: draft };
        if (ask.questions.length === 1) void submitAsk(ask, draft, customDraft);
        else render();
      }
    }
  } else if (action === "ask-custom-toggle") {
    const askId = target.dataset["ask"] ?? "";
    const questionId = target.dataset["q"] ?? "";
    const customDraft = { ...(state.askCustom[askId] ?? {}) };
    if (customDraft[questionId] === undefined) customDraft[questionId] = "";
    else delete customDraft[questionId];
    state.askCustom = { ...state.askCustom, [askId]: customDraft };
    const draft = { ...(state.askDraft[askId] ?? {}) };
    delete draft[questionId];
    state.askDraft = { ...state.askDraft, [askId]: draft };
    render();
    const input = document.querySelector(`.ask-custom-input[data-ask="${askId}"][data-q="${questionId}"]`) as HTMLInputElement | null;
    input?.focus();
  } else if (action === "ask-submit") {
    const askId = target.dataset["ask"] ?? "";
    const ask = findAsk(askId);
    if (ask !== undefined) void submitAsk(ask, state.askDraft[askId] ?? {}, state.askCustom[askId] ?? {});
  } else if (action === "ask-skip") {
    const askId = target.dataset["ask"] ?? "";
    const ask = findAsk(askId);
    if (ask !== undefined) void submitAsk(ask, {}, {});
  }
});

root.addEventListener("pointerdown", (event) => {
  const target = event.target as HTMLElement;
  // Send on pointerdown so the tap never blurs the textarea and drops the keyboard/layout before click lands.
  if (target.closest("[data-action='send']") !== null) {
    event.preventDefault();
    void sendPrompt();
    return;
  }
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

function submitProject(create: boolean): void {
  state.projectError = "";
  state.projectMissing = false;
  void api<{ project: Project }>("/api/projects", { method: "POST", body: JSON.stringify({ path: state.projectPath, create }) })
    .then(async () => {
      state.addingProject = false;
      state.projectPath = "";
      state.pathSuggestions = [];
      await refreshProjects();
      render();
    })
    .catch((error: unknown) => {
      if (!create && (error as { status?: unknown }).status === 404) state.projectMissing = true;
      else state.projectError = errorMessage(error);
      render();
    });
}

root.addEventListener("submit", (event) => {
  const form = (event.target as HTMLElement).closest("form[data-action='submit-project']");
  if (form === null) return;
  event.preventDefault();
  submitProject(false);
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
    if (state.slashOpen || wasOpen) updateChat();
  } else if (target.id === "project-path") {
    state.projectPath = (target as HTMLInputElement).value;
    if (state.projectMissing) {
      state.projectMissing = false;
      document.querySelector(".form-warning")?.remove();
    }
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
  } else if (target.id === "reviews-search") {
    state.reviews.search = (target as HTMLInputElement).value;
    render();
  } else if (target.classList.contains("ask-custom-input")) {
    const askId = target.dataset["ask"] ?? "";
    const questionId = target.dataset["q"] ?? "";
    state.askCustom = { ...state.askCustom, [askId]: { ...(state.askCustom[askId] ?? {}), [questionId]: (target as HTMLInputElement).value } };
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

root.addEventListener(
  "scroll",
  (event) => {
    updateJumpButton();
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.id !== "transcript") return;
    scheduleScrollSave();
    if (jumpScrollActive) return;
    const nearBottom = target.scrollHeight - target.scrollTop - target.clientHeight <= 4;
    stickToBottom = nearBottom;
  },
  true,
);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void checkForUpdate();
  else saveScrollNow();
});
window.addEventListener("pagehide", saveScrollNow);

// Pull-to-refresh on list pages (not chat/settings, where there is no list to reload)
const PULL_THRESHOLD = 60;
let pullStart: { x: number; y: number } | null = null;
let pullDistance = 0;
let pullBusy = false;
const pullHint = document.createElement("div");
pullHint.className = "pull-hint";
document.body.append(pullHint);

function showPullHint(distance: number, label: string): void {
  const shown = Math.min(distance, 44);
  pullHint.textContent = label;
  pullHint.style.transform = `translateY(calc(-100% + ${shown}px))`;
}

function listAtTop(): boolean {
  const main = root.querySelector<HTMLElement>(".main");
  return window.scrollY <= 0 && (main === null || main.scrollTop <= 0);
}

function canPullRefresh(): boolean {
  return (
    state.openSessionId === null &&
    !state.settingsOpen &&
    !state.files.open &&
    !state.picker.open &&
    state.lightbox === null &&
    listAtTop()
  );
}

document.addEventListener(
  "touchstart",
  (event) => {
    if (pullBusy || event.touches.length !== 1 || !canPullRefresh()) return;
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea")) return;
    pullStart = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    pullDistance = 0;
  },
  { passive: true },
);

document.addEventListener(
  "touchmove",
  (event) => {
    if (pullStart === null) return;
    if (event.touches.length !== 1 || !listAtTop() || !canPullRefresh()) {
      pullStart = null;
      showPullHint(0, "");
      return;
    }
    const dx = event.touches[0].clientX - pullStart.x;
    const dy = event.touches[0].clientY - pullStart.y;
    if (dy <= 0 || Math.abs(dx) > dy) {
      if (dy < 0) {
        pullStart = null;
        showPullHint(0, "");
      }
      return;
    }
    pullDistance = dy * 0.5;
    event.preventDefault();
    showPullHint(pullDistance, pullDistance >= PULL_THRESHOLD ? "Release to refresh" : "Pull to refresh");
  },
  { passive: false },
);

async function endPull(endEvent: TouchEvent): Promise<void> {
  if (pullStart === null) return;
  pullStart = null;
  if (pullDistance >= PULL_THRESHOLD && endEvent.type === "touchend") {
    pullBusy = true;
    showPullHint(44, "Refreshing…");
    try {
      await Promise.all([refreshProjects(), refreshSessions(), refreshSettings(), checkForUpdate()]);
      if (state.tab === "reviews") await loadReviews(true);
      render();
    } finally {
      pullBusy = false;
      pullDistance = 0;
      showPullHint(0, "");
    }
    return;
  }
  pullDistance = 0;
  showPullHint(0, "");
}

document.addEventListener("touchend", (event) => void endPull(event), { passive: true });
document.addEventListener("touchcancel", (event) => void endPull(event), { passive: true });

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
  } else if (target.id === "auto-archive-select") {
    const autoArchiveDays = Number(target.value);
    void api<{ autoArchiveDays: number }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ autoArchiveDays }),
    })
      .then(async (result) => {
        state.autoArchiveDays = result.autoArchiveDays;
        await refreshSessions();
        render();
      })
      .catch((error: unknown) => {
        state.notice = errorMessage(error);
        render();
      });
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
          updateChat();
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
        updateChat();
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
  state.tab = location?.tab === "projects" ? "projects" : location?.tab === "reviews" ? "reviews" : "casual";
  state.projects = readCache<Project[]>("tau.cache.projects") ?? [];
  state.sessions = readCache<SessionInfo[]>("tau.cache.sessions") ?? [];
  const reviewsLocation = readCache<{ open?: { repoPath: string; number: number } | null; screen?: string }>("tau.reviewsLocation");
  if (reviewsLocation?.open && typeof reviewsLocation.open.repoPath === "string" && Number.isInteger(reviewsLocation.open.number) && reviewsLocation.open.number > 0) {
    state.reviews.open = reviewsLocation.open;
    state.reviews.screen = reviewsLocation.screen === "plan" ? "plan" : "detail";
  }
  render();
  await Promise.all([refreshProjects(), refreshSessions(), refreshSettings(), refreshReviews()]);
  if (state.tab === "reviews") {
    void loadReviews();
    if (state.reviews.open !== null) void refreshPrDetail(true);
  }
  await checkForUpdate();
  const savedId = location?.sessionId ?? null;
  if (savedId !== null && openSession(savedId) !== undefined) {
    await openChat(savedId, false);
  } else {
    if (savedId !== null) saveLocation();
    render();
  }
  connectSocket();
}

void boot();
