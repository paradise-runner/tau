# AGENTS.md

Small web console for Pi Coding Agent. Keep it small and reliable.

## Run

```bash
npm start          # gateway :8604 + daemon :8605
npm test           # node:test, co-located src/**/*.test.ts
npm run typecheck  # tsc --noEmit — run before finishing
npm run build      # bundles client to dist/client
```

Node 24+. No linter/formatter configured.

## Map

- `src/server.ts` — gateway: HTTP, files, WebSocket, static client
- `src/daemon.ts` — daemon: owns live Pi sessions
- `src/reviews.ts`, `forges.ts`, `worktrees.ts` — Reviews tab
- `src/client/` — vanilla TS client, no framework
- `src/*.ts` — domain logic + co-located tests
- `scripts/` — build / service / icons
- `DESIGN.md` — locked UI/product design; `VISION.md` — scope and non-goals
- `docs/configuration.md`, `docs/reviews.md` — env vars, review rules

## Rules

- **Two processes, clean split.** Gateway restarts never touch agent work. Daemon owns sessions and state; gateway owns HTTP/browser.
- **State = plain files** under `TAU_DATA_DIR` (`~/.tau`). Restart must resume, never lose sessions.
- **Prove with a test.** Domain logic gets a co-located `*.test.ts` using `node:test` + `node:assert/strict`.
- **Mobile first.** Desktop extends the same layout.
- **No new dependencies** unless standard library / platform can't do it. No UI framework, no linter.
- **No login by design.** Host/Origin checks are the security boundary — don't weaken `auth.ts`.
- **Don't add unasked features.** `VISION.md` lists explicit non-goals; most things are "plugins later".
- **Log errors, fail loudly.** No silent catches; return explicit error states.
- **Known limits go in README** under `## Known limits` (and docs where relevant).

## TypeScript style

- `strict`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `noEmit`.
- Relative imports include `.ts` extension: `import { x } from "./x.ts"`.
- Type-only imports use `import type`.
- `process.env["NAME"]` bracket access (no `any`/unchecked index).
- Comments: one line explaining *why*, only where code can't say it.
- Deferred hacks get `// shortcut: <limit>, <when to upgrade>`.
- Match the existing file: small functions, plain objects, direct `fetch`, minimal abstraction.

## Done checklist

- [ ] `npm test` passes
- [ ] `npm run typecheck` passes
- [ ] New logic has a test
- [ ] UI change checked on mobile width
- [ ] Docs/limits updated if behavior or config changed
