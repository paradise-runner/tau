import { state, type SessionInfo, type SettingsPage, type SkillView } from "../state.ts";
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

const PAGE_TITLES: Record<Exclude<SettingsPage, "index">, string> = {
  appearance: "Appearance",
  chat: "Chat",
  models: "Models",
  projects: "Projects & Skills",
  reviews: "Reviews",
  sessions: "Sessions",
};

function archivedRow(session: SessionInfo): string {
  return `<li class="session-row">
      <span class="session-open">
        <span class="session-main">
          <span class="session-title">${esc(session.title)}</span>
          <span class="session-meta">${timeAgo(session.archivedAt ?? session.updatedAt)}</span>
        </span>
      </span>
      <button class="iconbtn muted" data-action="restore-session" data-id="${session.id}" aria-label="Restore session">${icon("restore", "sm")}</button>
      <button class="iconbtn muted" data-action="delete-session" data-id="${session.id}" aria-label="Delete session">${icon("x", "sm")}</button>
    </li>`;
}

function linkHtml(page: Exclude<SettingsPage, "index">, label: string, summary: string): string {
  return `<button class="setting-link" data-action="settings-page" data-page="${page}">
    <span class="setting-text">
      <strong>${label}</strong>
      <span>${esc(summary)}</span>
    </span>
    <span class="setting-link-chevron">${icon("chevronRight", "sm")}</span>
  </button>`;
}

function indexHtml(): string {
  const theme = getTheme();
  const color = THEME_COLORS.find((option) => option.id === getThemeColor())?.name ?? "";
  const sendKey = getSendKey();
  const thinkingPref = getThinkingPref();
  const defaultModel = getDefaultModel();
  const defaultThinking = getDefaultThinking();
  const modelName = defaultModel === ""
    ? "Server default"
    : state.picker.models.find((model) => favKey(model) === defaultModel)?.name ?? defaultModel;
  const roots = state.reviews.config?.roots ?? [];
  const worktrees = state.reviews.worktrees ?? [];
  const archived = state.sessions.filter((session) => session.archivedAt !== undefined).length;
  const projectCount = state.projects.length;
  const skillPart = state.skills.loaded ? `${state.skills.skills.length} skill${state.skills.skills.length === 1 ? "" : "s"}` : "Skills";
  const themeLabel = `${theme[0]!.toUpperCase()}${theme.slice(1)} · ${color}`;
  return `<div class="about-tau">
      <img class="about-tau-logo" src="/tau-logo.svg" alt="" aria-hidden="true" />
      <div class="about-tau-text">
        <strong>tau</strong>
        <span>Pi Coding Agent sessions from any browser.</span>
      </div>
    </div>
    <div class="setting-links">
      ${linkHtml("appearance", "Appearance", themeLabel)}
      ${linkHtml("chat", "Chat", `${sendKey === "enter" ? "Enter" : "⌘ Enter"} · Thinking ${thinkingPref}`)}
      ${linkHtml("models", "Models", `${modelName} · ${defaultThinking === "" ? "model default" : defaultThinking}`)}
      ${linkHtml("projects", "Projects & Skills", `${projectCount} project${projectCount === 1 ? "" : "s"} · ${skillPart}`)}
      ${linkHtml("reviews", "Reviews", `${roots.length} root${roots.length === 1 ? "" : "s"} · ${worktrees.length} worktree${worktrees.length === 1 ? "" : "s"}`)}
      ${linkHtml("sessions", "Sessions", `${archived} archived`)}
    </div>`;
}

function appearanceHtml(): string {
  const theme = getTheme();
  const themeColor = getThemeColor();
  const dark = effectiveDark();
  const options: Theme[] = ["light", "dark", "system"];
  return `<div class="section-head"><span class="micro">Appearance</span></div>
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
      </div>`;
}

function chatHtml(): string {
  const sendKey = getSendKey();
  const thinkingPref = getThinkingPref();
  return `<div class="section-head"><span class="micro">Chat</span></div>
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
      </div>`;
}

function modelsHtml(): string {
  const defaultModel = getDefaultModel();
  const defaultThinking = getDefaultThinking();
  const thinkingLevels = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"];
  const modelOptions = state.picker.loaded
    ? state.picker.models.map((model) => {
        const value = favKey(model);
        return `<option value="${esc(value)}" ${defaultModel === value ? "selected" : ""}>${esc(model.name)}</option>`;
      }).join("")
    : `<option value="" disabled>Loading models…</option>`;
  return `<div class="section-head"><span class="micro">Models</span></div>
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
      </div>`;
}

function skillRow(skill: SkillView): string {
  const scopeLabel = skill.scope === "package" ? `Package · ${skill.source}` : skill.scope === "project" ? "Project" : "User";
  return `<div class="setting-row skill-row">
    <div class="setting-text">
      <strong>${esc(skill.name)} <span class="tag">${esc(scopeLabel)}</span>${skill.manualOnly ? `<span class="tag">manual only</span>` : ""}</strong>
      <span>${esc(skill.description)}</span>
      <span class="skill-path mono">${esc(skill.path)}</span>
    </div>
  </div>`;
}

function skillsHtml(): string {
  if (state.skills.error !== "") {
    return `<div class="setting-row"><div class="setting-text"><strong>Skills request failed</strong><span>${esc(state.skills.error)}</span></div><span class="dot-warn"></span></div>`;
  }
  if (!state.skills.loaded) {
    return `<div class="setting-row"><div class="setting-text"><span>Loading skills…</span></div></div>`;
  }
  const skills = state.skills.skills;
  const count = (scope: SkillView["scope"]): number => skills.filter((skill) => skill.scope === scope).length;
  const summary = `${count("user")} user · ${count("project")} project · ${count("package")} package`;
  const diagnostics = state.skills.diagnostics
    .map((diagnostic) => `<div class="setting-row">
      <div class="setting-text">
        <strong>Skill warning</strong>
        <span>${esc(diagnostic.message)}${diagnostic.path === "" ? "" : ` · ${esc(diagnostic.path)}`}</span>
      </div>
      <span class="dot-warn"></span>
    </div>`)
    .join("");
  return `<div class="section-head"><span class="micro">Skills (${skills.length})</span></div>
    <div class="setting-row">
      <div class="setting-text">
        <strong>${esc(summary)}</strong>
        <span>Pi picks these up automatically. Turn individual skills off for a project from its skills panel in Projects.</span>
      </div>
    </div>
    ${diagnostics}
    ${skills.length === 0 ? `<div class="setting-row"><div class="setting-text"><span>No skills found. Add one under ~/.agents/skills or a project's .agents/skills folder.</span></div></div>` : skills.map(skillRow).join("")}`;
}

function projectsHtml(): string {
  return `<div class="section-head"><span class="micro">Projects</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Start paths at</strong>
          <span>Where project path suggestions begin.</span>
        </div>
        <input id="paths-root-input" class="setting-select" type="text" placeholder="~/git" value="${esc(getPathRoot())}" autocomplete="off" />
      </div>
      ${skillsHtml()}`;
}

function reviewsHtml(): string {
  const roots = state.reviews.config?.roots ?? [];
  const snapshot = state.reviews.snapshot;
  const worktrees = state.reviews.worktrees ?? [];
  return `<div class="section-head"><span class="micro">Reviews</span></div>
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
      ${worktrees.length === 0 ? `<div class="setting-row"><div class="setting-text"><span>No worktrees yet.</span></div></div>` : worktrees.map((worktree) => `<div class="setting-row">
        <div class="setting-text">
          <strong class="mono">${esc(worktree.path.replace(/^.*\/\.tau\//, "~/.tau/"))}</strong>
          <span>${worktree.state === "clean" ? "clean" : worktree.state === "local-changes" ? `${worktree.aheadOfRemote} unpushed commit${worktree.aheadOfRemote === 1 ? "" : "s"} / local edits` : "missing"} · ${timeAgo(worktree.createdAt)}</span>
        </div>
        <button class="btn ghost small" data-action="discard-worktree" data-repo="${esc(worktree.repoPath)}" data-number="${worktree.number}">Discard</button>
      </div>`).join("")}`;
}

function sessionsHtml(): string {
  const archived = state.sessions
    .filter((session) => session.archivedAt !== undefined)
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
  return `<div class="section-head"><span class="micro">Sessions</span></div>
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
      <div class="section-head"><span class="micro">Archived (${archived.length})</span></div>
      <ul class="session-list">
        ${archived.length === 0 ? `<li class="empty">No archived sessions.</li>` : archived.map(archivedRow).join("")}
      </ul>`;
}

function pageHtml(page: Exclude<SettingsPage, "index">): string {
  if (page === "appearance") return appearanceHtml();
  if (page === "chat") return chatHtml();
  if (page === "models") return modelsHtml();
  if (page === "projects") return projectsHtml();
  if (page === "reviews") return reviewsHtml();
  return sessionsHtml();
}

export function settingsHtml(): string {
  const page = state.settingsPage;
  const title = page === "index" ? "Settings" : PAGE_TITLES[page];
  return `<section class="chat settings">
    <header class="chat-head">
      ${page === "index" ? "" : `<button class="iconbtn" data-action="settings-back" aria-label="Back">${icon("chevronLeft")}</button>`}
      <div class="chat-head-main"><div class="chat-title">${title}</div></div>
    </header>
    <div class="transcript">
      ${page === "index" ? indexHtml() : pageHtml(page)}
    </div>
  </section>`;
}
