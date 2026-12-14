import { state, type SessionInfo } from "../state.ts";
import { esc, getPathRoot, icon, timeAgo } from "../ui.ts";

export function sessionRow(session: SessionInfo): string {
  const live = session.isStreaming === true;
  return `<li class="session-row">
    <button class="session-open" data-action="open-session" data-id="${session.id}">
      <span class="glyph">${icon(session.kind === "casual" ? "chat" : "folder", "sm")}</span>
      <span class="session-main">
        <span class="session-title">${esc(session.title)}</span>
        <span class="session-meta">${live ? `<span class="live-dot"></span>Working · ` : ""}${timeAgo(session.updatedAt)}</span>
      </span>
    </button>
    <button class="iconbtn muted" data-action="delete-session" data-id="${session.id}" aria-label="Delete session">${icon("x", "sm")}</button>
  </li>`;
}

export function matchesSearch(session: SessionInfo): boolean {
  const query = state.search.trim().toLowerCase();
  return query === "" || session.title.toLowerCase().includes(query);
}


export function searchBarHtml(): string {
  return `<div class="search-bar">${icon("search", "sm")}<input id="session-search" type="text" placeholder="Search sessions" value="${esc(state.search)}" autocomplete="off" /></div>`;
}

export function casualTabHtml(): string {
  const sessions = state.sessions.filter((session) => session.kind === "casual" && matchesSearch(session));
  const count = sessions.length;
  return `<header class="screen-head">
      <div class="screen-head-main">
        <span class="screen-title">Casual</span>
        <span class="count">${count} conversation${count === 1 ? "" : "s"}</span>
      </div>
      <div class="topbar-actions"><button class="btn" data-action="new-casual">${icon("plus", "xs")}New</button></div>
    </header>
    ${searchBarHtml()}
    <div class="section-head"><span class="micro">Recent</span></div>
    <ul class="session-list">
      ${sessions.map(sessionRow).join("") || `<li class="empty">${state.search.trim() === "" ? "Ask anything. Casual chats are not tied to a project." : "No matching chats."}</li>`}
    </ul>`;
}

export function projectsTabHtml(): string {
  const searching = state.search.trim() !== "";
  const visible = state.projects
    .map((project) => ({
      project,
      sessions: state.sessions.filter((session) => session.projectId === project.id && matchesSearch(session)),
      allCount: state.sessions.filter((session) => session.projectId === project.id).length,
    }))
    .filter(({ sessions }) => !searching || sessions.length > 0);
  const inbox = visible
    .map(({ project, sessions, allCount }) => {
      const collapsed = !searching && state.collapsed[project.id] === true;
      const body = collapsed
        ? ""
        : `<div class="group-body">
            <ul class="session-list">${sessions.map(sessionRow).join("")}</ul>
            ${sessions.length === 0 ? `<p class="empty">No sessions yet.</p>` : ""}
          </div>`;
      return `<section class="group">
        <div class="group-head">
          <button class="group-toggle" data-action="toggle-project" data-id="${project.id}">
            <span class="chevron">${icon(collapsed ? "chevronRight" : "chevronDown", "xs")}</span>
            <span class="group-name">${esc(project.name)}</span>
            <span class="count">${searching ? `${sessions.length}/${allCount}` : allCount}</span>
          </button>
          <button class="iconbtn muted" data-action="new-session" data-id="${project.id}" aria-label="New session in ${esc(project.name)}">${icon("plus", "sm")}</button>
        </div>
        ${body}
      </section>`;
    })
    .join("");
  const addForm = state.addingProject
    ? `<form class="add-form" data-action="submit-project">
        <input id="project-path" type="text" placeholder="${esc(getPathRoot())} or /path/to/project" value="${esc(state.projectPath)}" autocomplete="off" />
        <button class="btn" type="submit">Add</button>
      </form>
      ${state.pathSuggestions.length === 0 ? "" : `<div class="path-suggest">${state.pathSuggestions.map((path) => `<button type="button" class="path-suggest-item" data-action="pick-path" data-path="${esc(path)}">${icon("folder", "xs")}<span>${esc(path)}</span></button>`).join("")}</div>`}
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
