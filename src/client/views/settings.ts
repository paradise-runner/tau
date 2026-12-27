import { state, type SessionInfo } from "../state.ts";
import { forgeLabel } from "./reviews.ts";
import {
  esc,
  effectiveDark,
  favKey,
  getDefaultModel,
  getDefaultThinking,
  getPathRoot,
  getSendKey,
  getTheme,
  getThemeColor,
  getThinkingPref,
  icon,
  THEME_COLORS,
  timeAgo,
  type Theme,
} from "../ui.ts";

export function settingsHtml(): string {
  const archived = state.sessions
    .filter((session) => session.archivedAt !== undefined)
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
  const archivedRow = (session: SessionInfo): string => `<li class="session-row">
      <span class="session-open">
        <span class="session-main">
          <span class="session-title">${esc(session.title)}</span>
          <span class="session-meta">${timeAgo(session.archivedAt ?? session.updatedAt)}</span>
        </span>
      </span>
      <button class="iconbtn muted" data-action="restore-session" data-id="${session.id}" aria-label="Restore session">${icon("restore", "sm")}</button>
      <button class="iconbtn muted" data-action="delete-session" data-id="${session.id}" aria-label="Delete session">${icon("x", "sm")}</button>
    </li>`;
  const theme = getTheme();
  const themeColor = getThemeColor();
  const dark = effectiveDark();
  const options: Theme[] = ["light", "dark", "system"];
  const sendKey = getSendKey();
  const thinkingPref = getThinkingPref();
  const defaultModel = getDefaultModel();
  const roots = state.reviews.config?.roots ?? [];
  const snapshot = state.reviews.snapshot;
  const defaultThinking = getDefaultThinking();
  const thinkingLevels = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"];
  const modelOptions = state.picker.loaded
    ? state.picker.models.map((model) => {
        const value = favKey(model);
        return `<option value="${esc(value)}" ${defaultModel === value ? "selected" : ""}>${esc(model.name)}</option>`;
      }).join("")
    : `<option value="" disabled>Loading models…</option>`;
  return `<section class="chat settings">
    <header class="chat-head">
      <div class="chat-head-main"><div class="chat-title">Settings</div></div>
    </header>
    <div class="transcript">
      <div class="about-tau">
        <img class="about-tau-logo" src="/tau-logo.svg" alt="" aria-hidden="true" />
        <div class="about-tau-text">
          <strong>tau</strong>
          <span>Pi Coding Agent sessions from any browser.</span>
        </div>
      </div>
      <div class="section-head"><span class="micro">Appearance</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Theme</strong>
          <span>Light, dark, or match this device.</span>
        </div>
        <div class="seg-group">
          ${options.map((option) => `<button class="seg ${theme === option ? "active" : ""}" data-action="set-theme" data-theme-choice="${option}">${option[0]!.toUpperCase()}${option.slice(1)}</button>`).join("")}
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Theme color</strong>
          <span>Accent used across the interface.</span>
        </div>
        <div class="swatches">
          ${THEME_COLORS.map((color) => `<button class="swatch ${themeColor === color.id ? "active" : ""}" data-action="set-theme-color" data-value="${color.id}" style="--swatch:${dark ? color.dark : color.light}" aria-label="${color.name}" title="${color.name}"></button>`).join("")}
        </div>
      </div>
      <div class="section-head"><span class="micro">Chat</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Send key</strong>
          <span>How Enter sends a message.</span>
        </div>
        <div class="seg-group">
          <button class="seg ${sendKey === "enter" ? "active" : ""}" data-action="set-send-key" data-value="enter">Enter</button>
          <button class="seg ${sendKey === "meta" ? "active" : ""}" data-action="set-send-key" data-value="meta">⌘ Enter</button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Show thinking</strong>
          <span>Hide, collapse, or open reasoning by default.</span>
        </div>
        <div class="seg-group">
          <button class="seg ${thinkingPref === "hidden" ? "active" : ""}" data-action="set-thinking-pref" data-value="hidden">Hidden</button>
          <button class="seg ${thinkingPref === "collapsed" ? "active" : ""}" data-action="set-thinking-pref" data-value="collapsed">Collapsed</button>
          <button class="seg ${thinkingPref === "expanded" ? "active" : ""}" data-action="set-thinking-pref" data-value="expanded">Open</button>
        </div>
      </div>
      <div class="section-head"><span class="micro">Models</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Default model</strong>
          <span>Used when a new chat starts.</span>
        </div>
        <select id="default-model-select" class="setting-select">
          <option value="" ${defaultModel === "" ? "selected" : ""}>Server default</option>
          ${modelOptions}
        </select>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Default thinking level</strong>
          <span>Used when a new chat starts.</span>
        </div>
        <select id="default-thinking-select" class="setting-select">
          ${thinkingLevels.map((level) => `<option value="${level}" ${defaultThinking === level ? "selected" : ""}>${level === "" ? "Model default" : level}</option>`).join("")}
        </select>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Favourite models</strong>
          <span>Star models in the model picker to keep them on top.</span>
        </div>
      </div>
      <div class="section-head"><span class="micro">Projects</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Start paths at</strong>
          <span>Where project path suggestions begin.</span>
        </div>
        <input id="paths-root-input" class="setting-select" type="text" placeholder="~/git" value="${esc(getPathRoot())}" autocomplete="off" />
      </div>
      <div class="section-head"><span class="micro">Sessions</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Auto-archive</strong>
          <span>Archive idle sessions after this long. Off by default.</span>
        </div>
        <select id="auto-archive-select" class="setting-select">
          <option value="0" ${state.autoArchiveDays === 0 ? "selected" : ""}>Off</option>
          <option value="30" ${state.autoArchiveDays === 30 ? "selected" : ""}>30 days</option>
          <option value="90" ${state.autoArchiveDays === 90 ? "selected" : ""}>90 days</option>
        </select>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Archive inactive</strong>
          <span>Archive every session untouched for 30 days.</span>
        </div>
        <button class="btn" data-action="archive-old">Archive now</button>
      </div>
      <div class="section-head"><span class="micro">Reviews</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Review roots</strong>
          <span>Folders scanned for git repositories with forge remotes.</span>
        </div>
      </div>
      ${roots.map((root) => `<div class="setting-row">
        <div class="setting-text"><strong class="mono">${esc(root)}</strong></div>
        <button class="btn ghost small" data-action="remove-review-root" data-root="${esc(root)}">Remove</button>
      </div>`).join("")}
      <div class="setting-row setting-form-row">
        <input id="review-root-input" class="setting-select" type="text" placeholder="~/git or /path/to/repos" autocomplete="off" />
        <button class="btn" data-action="add-review-root">Add root</button>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Forges</strong>
          <span>Forgejo uses a per-host access token; GitHub uses the gh CLI; GitLab uses the glab CLI.</span>
        </div>
      </div>
      ${state.reviews.error === "" ? "" : `<div class="setting-row"><div class="setting-text"><strong>Reviews request failed</strong><span>${esc(state.reviews.error)}</span></div><span class="dot-warn"></span></div>`}
      ${(snapshot?.forges ?? []).filter((status) => status.forge !== "local" && status.forge !== "unsupported").map((status) => `<div class="setting-row">
        <div class="setting-text">
          <strong>${esc(forgeLabel(status.forge))}${status.host === "" ? "" : ` <span class="mono">${esc(status.host)}</span>`}</strong>
          <span>${esc(status.message)}</span>
        </div>
        <span class="${status.ok ? "dot-ok" : "dot-warn"}"></span>
      </div>`).join("") || `<div class="setting-row"><div class="setting-text"><span>No forge status yet — refreshing…</span></div></div>`}
      <div class="setting-row setting-form-row">
        <input id="forge-host-input" class="setting-select" type="text" placeholder="Forgejo host (e.g. localhost:3000)" autocomplete="off" />
        <input id="forge-token-input" class="setting-select" type="password" placeholder="Access token" autocomplete="off" />
        <button class="btn" data-action="save-forge-token">Save token</button>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Worktrees</strong>
          <span>One detached worktree per PR under ~/.tau/worktrees. Dirty worktrees are kept by cleanup.</span>
        </div>
        <button class="btn ghost" data-action="cleanup-worktrees">Clean up closed</button>
      </div>
      ${(state.reviews.worktrees ?? []).length === 0 ? `<div class="setting-row"><div class="setting-text"><span>No worktrees yet.</span></div></div>` : (state.reviews.worktrees ?? []).map((worktree) => `<div class="setting-row">
        <div class="setting-text">
          <strong class="mono">${esc(worktree.path.replace(/^.*\/\.tau\//, "~/.tau/"))}</strong>
          <span>${worktree.state === "clean" ? "clean" : worktree.state === "local-changes" ? `${worktree.aheadOfRemote} unpushed commit${worktree.aheadOfRemote === 1 ? "" : "s"} / local edits` : "missing"} · ${timeAgo(worktree.createdAt)}</span>
        </div>
        <button class="btn ghost small" data-action="discard-worktree" data-repo="${esc(worktree.repoPath)}" data-number="${worktree.number}">Discard</button>
      </div>`).join("")}
      <div class="section-head"><span class="micro">Archived (${archived.length})</span></div>
      <ul class="session-list">
        ${archived.length === 0 ? `<li class="empty">No archived sessions.</li>` : archived.map(archivedRow).join("")}
      </ul>
    </div>
  </section>`;
}
