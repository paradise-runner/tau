# Tau — product vision (draft)

Tau is a small, reliable web console for Pi Coding Agent sessions: add a folder, start a session, talk to the agent from any browser, and keep the agent running when the browser closes. It does the core loop well and lets everything else be an extension.

## Why fork the idea, not the code

PI WEB is ~230k lines across 1,148 files (118k in the browser client), 25 runtime dependencies, and three services (gateway, session daemon, client build). Most of that is not the core loop: fleet federation, plugin catalogs and recovery, package management UI, scheduled tasks, relays, workflows, MCP manager, i18n, PWA, themes, editor and renderer plugins. Tau keeps the model that works — Machine → Project → Workspace → Session, sessions owned server-side, Pi SDK underneath — and drops the rest.

## What tau v1 does

1. **Projects and sessions.** Add a folder as a project; sessions run in the project root. No workspaces.
2. **Sessions.** Start, resume, archive. Owned by the server, not the browser. Survive disconnect and server restart.
3. **Chat.** Streaming text, tool calls, ask-user prompts, cancel, queued prompts, image/file attachments, model and thinking picker.
4. **Files.** Browse, read and write text files, with SVG preview.
5. **Remote access.** Bind localhost by default; one shared token (`TAU_TOKEN`) plus Host/Origin checks for private-network access.
6. **Not built yet: extensions.** A small typed plugin API (browser panel, palette command, message renderer, server route, config) is planned, not implemented. Agent-side extensions stay Pi's job: Pi packages, extensions, skills and prompts are installed through Pi, not through tau.

## What tau v1 does not do

- Extension/plugin API (browser or server plugins).

- Multi-machine fleet, tokens, proxy routes.
- Plugin catalog, capability negotiation, recovery, project trust prompts.
- Pi package management UI.
- Scheduled tasks, relays, workflows, MCP manager, session naming.
- i18n, PWA, theme gallery, rich editor (CodeMirror), mermaid/highlight.js renderers.
- Installers, Docker images, auto-update, doctor.

These come back only as plugins or after the core loop is boringly reliable.

## Reliability rules

- State is plain files on disk; restart resumes sessions instead of losing them.
- Two owners, cleanly split: the session daemon owns live sessions; the gateway owns HTTP, static assets and browser connections. Gateway restarts never touch agent work; daemon restarts resume from disk.
- Bounded payloads, explicit failure states, no silent plugin breakage.
- Every rule above has a test.

## Decisions (locked)

1. **Process model:** two processes — gateway (web/API/static client) and session daemon (owns live sessions). A gateway or UI restart never interrupts a running agent.
2. **Extension model:** runtime-loaded browser + server plugin entries with a tiny typed API (~5 surfaces: panel, palette command, message renderer, server route, config).
3. **v1 surface:** projects, workspaces, sessions, chat, files. Terminal and git worktrees in v1.1. (Design update: workspaces dropped; see DESIGN.md.)
4. **Stack:** Fastify + TypeScript server, vanilla TS client, no UI framework.
5. **Interface:** mobile-first two-tab navigation (Casual, Projects); Projects is an inbox of collapsible projects holding sessions; Casual is a prominent project-less chat for quick search-like questions. See DESIGN.md.

## Next

Write the architecture note: process split, IPC protocol, session persistence, plugin contract.
