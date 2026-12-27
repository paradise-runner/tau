import { isUnread, runDisplay } from "../../runState.ts";
import { state, type Project, type SessionInfo, type SessionStatus } from "../state.ts";
import { esc, getPathRoot, icon, timeAgo } from "../ui.ts";

export function matchesSearch(session: SessionInfo): boolean {
  const query = state.search.trim().toLowerCase();
  return query === "" || session.title.toLowerCase().includes(query);
}

export function sessionsInScope(scope: string): SessionInfo[] {
  return state.sessions
    .filter((session) => session.archivedAt === undefined && matchesSearch(session))
    .filter((session) => (scope === "casual" ? session.kind === "casual" : session.projectId === scope))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function selectingScope(scope: string): boolean {
  return state.selecting?.scope === scope;
}

function isSelected(id: string): boolean {
  return state.selecting?.ids.includes(id) === true;
}

const STATUS_LABELS: Record<SessionStatus, string> = {
  done: "Finished",
  waiting: "Needs input",
  error: "Error",
  stopped: "Stopped",
};

const STATUS_ICONS: Record<SessionStatus, string> = {
  done: "check",
  waiting: "question",
  error: "alert",
  stopped: "stop",
};

function statusBadge(session: SessionInfo): string {
  const display = runDisplay(session);
  if (display === "idle" || display === "working" || display === "done") return "";
  const status: SessionStatus = display === "unread" ? "done" : display;
  const unread = isUnread(session);
  const label = STATUS_LABELS[status];
  return `<span class="status-badge ${status}${unread ? " unread" : ""}" role="img" aria-label="${label}" title="${label}">${icon(STATUS_ICONS[status], "xs")}</span>`;
}

export function sessionRow(session: SessionInfo, selecting = false): string {
  const live = runDisplay(session) === "working";
  const selected = selecting && isSelected(session.id);
  const badge = statusBadge(session);
  const meta = live
    ? `<span class="live-dot" role="img" aria-label="Working" title="Working"></span>${timeAgo(session.updatedAt)}`
    : `${badge === "" ? "" : `${badge} · `}${timeAgo(session.updatedAt)}`;
  return `<li class="session-row${selected ? " selected" : ""}">
    <button class="session-open" data-action="${selecting ? "toggle-select" : "open-session"}" data-id="${session.id}">
      ${selecting ? `<span class="check${selected ? " on" : ""}">${selected ? icon("check", "xs") : ""}</span>` : ""}
      <span class="session-main">
        <span class="session-title">${esc(session.title)}</span>
        <span class="session-meta">${meta}</span>
      </span>
    </button>
  </li>`;
}

function bulkBarHtml(scope: string): string {
  const visibleIds = sessionsInScope(scope).map((session) => session.id);
  const selected = state.selecting?.ids.length ?? 0;
  const allSelected = visibleIds.length > 0 && visibleIds.every(isSelected);
  return `<div class="bulk-bar">
    <span class="micro">${selected} selected</span>
    <div class="bulk-actions">
      <button class="btn" data-action="select-all" data-scope="${esc(scope)}">${allSelected ? "Clear" : "All"}</button>
      <button class="btn" data-action="bulk-archive" ${selected === 0 ? "disabled" : ""}>Archive</button>
      <button class="btn" data-action="bulk-delete" ${selected === 0 ? "disabled" : ""}>Delete</button>
      <button class="btn" data-action="cancel-select">Done</button>
    </div>
  </div>`;
}

export function searchBarHtml(): string {
  return `<div class="search-bar">${icon("search", "sm")}<input id="session-search" type="text" placeholder="Search sessions" value="${esc(state.search)}" autocomplete="off" /></div>`;
}

export function casualTabHtml(): string {
  const sessions = sessionsInScope("casual");
  const count = sessions.length;
  const selecting = selectingScope("casual");
  return `<header class="screen-head">
      <div class="screen-head-main">
        <span class="screen-title">Casual</span>
        <span class="count">${count} conversation${count === 1 ? "" : "s"}</span>
      </div>
      <div class="topbar-actions">
        ${count === 0 || selecting ? "" : `<button class="btn" data-action="start-select" data-scope="casual">Select</button>`}
        <button class="btn" data-action="new-casual">${icon("plus", "xs")}New</button>
      </div>
    </header>
    ${selecting ? bulkBarHtml("casual") : ""}
    ${searchBarHtml()}
    <div class="section-head"><span class="micro">Recent</span></div>
    <ul class="session-list">
      ${sessions.map((session) => sessionRow(session, selecting)).join("") || `<li class="empty">${state.search.trim() === "" ? "Ask anything. Casual chats are not tied to a project." : "No matching chats."}</li>`}
    </ul>`;
}

export function pathSuggestHtml(): string {
  return state.pathSuggestions
    .map((path) => `<button type="button" class="path-suggest-item" data-action="pick-path" data-path="${esc(path)}">${icon("folder", "xs")}<span>${esc(path)}</span></button>`)
    .join("");
}

function projectSkillsPanelHtml(project: Project): string {
  const panel = state.projectSkills;
  const disabled = project.disabledSkills ?? [];
  let body: string;
  if (panel.loading) {
    body = `<p class="empty">Loading skills…</p>`;
  } else if (panel.error !== "") {
    body = `<p class="notice">${esc(panel.error)}</p>`;
  } else if (panel.skills.length === 0) {
    body = `<p class="empty">No skills found for this project.</p>`;
  } else {
    const rows = panel.skills
      .map((skill) => {
        const on = !disabled.includes(skill.name);
        const scope = skill.scope === "package" ? `Package · ${skill.source}` : skill.scope === "project" ? "Project" : "User";
        return `<button class="skill-toggle${on ? "" : " off"}" data-action="toggle-project-skill" data-project="${project.id}" data-skill="${esc(skill.name)}" aria-pressed="${on}">
          <span class="switch${on ? " on" : ""}" aria-hidden="true"></span>
          <span class="setting-text">
            <strong>${esc(skill.name)} <span class="tag">${esc(scope)}</span>${skill.manualOnly ? `<span class="tag">manual only</span>` : ""}</strong>
            <span>${esc(skill.description)}</span>
          </span>
        </button>`;
      })
      .join("");
    const diagnostics = panel.diagnostics
      .map((diagnostic) => `<p class="form-warning">${diagnostic.type === "collision" ? "Name collision" : "Skill warning"}: ${esc(diagnostic.message)}${diagnostic.path === "" ? "" : ` · ${esc(diagnostic.path)}`}</p>`)
      .join("");
    body = `${diagnostics}${rows}`;
  }
  const offCount = panel.skills.length === 0 ? disabled.length : panel.skills.filter((skill) => disabled.includes(skill.name)).length;
  return `<div class="skills-panel">
    <div class="skills-panel-head">
      <span class="micro">Skills · ${esc(project.name)}</span>
      <span class="micro">${offCount === 0 ? "all on" : `${offCount} off`}</span>
    </div>
    <p class="skills-panel-note">Pi picks these up automatically. Turn off any you don't want in this project.</p>
    ${body}
    <p class="skills-panel-note">Applies to new sessions. Already-open chats keep their skills.</p>
  </div>`;
}

export function projectsTabHtml(): string {
  const searching = state.search.trim() !== "";
  const visible = state.projects
    .map((project) => {
      const all = state.sessions.filter((session) => session.projectId === project.id && session.archivedAt === undefined);
      return {
        project,
        sessions: sessionsInScope(project.id),
        allCount: all.length,
      };
    })
    .filter(({ sessions }) => !searching || sessions.length > 0);
  const inbox = visible
    .map(({ project, sessions, allCount }) => {
      const selecting = selectingScope(project.id);
      const collapsed = !searching && state.collapsed[project.id] === true;
      const body = collapsed
        ? ""
        : `<div class="group-body">
            ${selecting ? bulkBarHtml(project.id) : ""}
            <ul class="session-list">${sessions.map((session) => sessionRow(session, selecting)).join("")}</ul>
            ${sessions.length === 0 ? `<p class="empty">No sessions yet.</p>` : ""}
          </div>`;
      const skillsOpen = state.projectSkills.projectId === project.id;
      return `<section class="group">
        <div class="group-head">
          <button class="group-toggle" data-action="toggle-project" data-id="${project.id}">
            <span class="chevron">${icon(collapsed ? "chevronRight" : "chevronDown", "xs")}</span>
            <span class="group-name">${esc(project.name)}</span>
            <span class="count">${searching ? `${sessions.length}/${allCount}` : allCount}</span>
          </button>
          <button class="iconbtn muted" data-action="project-skills" data-id="${project.id}" aria-label="Skills for ${esc(project.name)}" aria-expanded="${skillsOpen}">${icon("skill", "sm")}</button>
          ${allCount === 0 || selecting ? "" : `<button class="iconbtn muted" data-action="start-select" data-scope="${project.id}" aria-label="Select sessions in ${esc(project.name)}">${icon("check", "sm")}</button>`}
          <button class="iconbtn muted" data-action="new-session" data-id="${project.id}" aria-label="New session in ${esc(project.name)}">${icon("plus", "sm")}</button>
        </div>
        ${skillsOpen ? projectSkillsPanelHtml(project) : ""}
        ${body}
      </section>`;
    })
    .join("");
  const addForm = state.addingProject
    ? `<form class="add-form" data-action="submit-project">
        <input id="project-path" type="text" placeholder="${esc(getPathRoot())} or /path/to/project" value="${esc(state.projectPath)}" autocomplete="off" />
        <button class="btn" type="submit">Add</button>
      </form>
      <div class="path-suggest" id="path-suggest"${state.pathSuggestions.length === 0 ? " hidden" : ""}>${pathSuggestHtml()}</div>
      ${state.projectMissing ? `<div class="form-warning">This folder doesn't exist yet. Creating it will make a new folder. <button class="btn" type="button" data-action="create-project">Create folder</button></div>` : ""}
      ${state.projectError === "" ? "" : `<div class="form-error">${esc(state.projectError)}</div>`}`
    : "";
  const emptyText = searching ? "No matching sessions." : "Add a folder to start a project.";
  return `<header class="screen-head">
      <div class="screen-head-main">
        <span class="screen-title">Projects</span>
        <span class="count">${state.projects.length} project${state.projects.length === 1 ? "" : "s"}</span>
      </div>
      <div class="topbar-actions"><button class="btn" data-action="add-project">${icon("plus", "xs")}Add project</button></div>
    </header>
    ${searchBarHtml()}
    ${addForm}
    <div class="inbox">${inbox || `<p class="empty">${emptyText}</p>`}</div>`;
}
