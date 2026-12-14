# Tau — design (locked)

## Model

- Machine → Project → Session. Workspaces are dropped; a project session runs in the project root.
- **Casual sessions are project-less (choice B):** the session record has an optional `projectId`; casual sessions have none and never appear under a project. Pi still needs a cwd, so casual runs in `~/.tau/casual`.
- Mobile first, desktop extends the same layout.

## Navigation

- **Bottom tab bar, two tabs: Casual · Projects (+ Settings gear).** Flat Tally-style bar: hairline top, square corners, thin active indicator, respect safe area.
- **Casual tab:** casual chat history list + new chat; opening a session is a full-screen chat.
- **Projects tab (inbox):** one scrolling list. Each project is a collapsible group holding its sessions, sorted by recent activity. Collapse state persists. Project row shows name, session count, add-session action.
- **Chat screen:** pushed over the tab bar, full-screen, composer pinned to bottom. Files open as a sheet from the chat header.
- **Desktop:** same two tabs become a persistent left rail (Casual, Projects inbox); chat in the center; Files panel on the right.
